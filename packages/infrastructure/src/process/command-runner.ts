import {
  CommandError,
  type CommandHandle,
  type CommandResult,
  type CommandRun,
  CommandRunner,
  type CommandRunOptions,
  type CommandSpawnOptions,
  type CommandStart,
  type CommandStartOptions,
} from '@watchtower/core/ports/process'
import type * as Cause from 'effect/Cause'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as PlatformError from 'effect/PlatformError'
import * as ChildProcess from 'effect/process/ChildProcess'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'
import * as Queue from 'effect/Queue'
import * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'

import { platformSpawnCommand, which } from './executable.js'

/**
 * `run` returns a non-zero exit as a success carrying `exitCode`, because some CLIs report state through it. Only
 * `run` has a deadline: a `start` child's lifetime is its scope. Each output stream is pumped once into an
 * unbounded queue, so independent readers cannot steal bytes from each other and an unread pipe cannot block the
 * child.
 */

function captureOutputs(
  handle: ChildProcessSpawner.ChildProcessHandle,
  command: string,
): Effect.Effect<CommandOutputStreams, never, Scope.Scope> {
  return Effect.gen(function* () {
    const stdout = yield* Queue.make<Uint8Array, CommandError | Cause.Done<void>>()
    const stderr = yield* Queue.make<Uint8Array, CommandError | Cause.Done<void>>()
    const all = yield* Queue.make<Uint8Array, CommandError | Cause.Done<void>>()
    let remaining = 2

    const pump = (
      source: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
      destination: OutputQueue,
      label: 'stdout' | 'stderr',
    ) =>
      Stream.runForEach(source, chunk =>
        Effect.gen(function* () {
          yield* Queue.offer(destination, chunk).pipe(Effect.catch(() => Effect.succeed(false)))
          yield* Queue.offer(all, chunk).pipe(Effect.catch(() => Effect.succeed(false)))
        }),
      ).pipe(
        Effect.matchEffect({
          onFailure: error => {
            const failure = streamFailure(command, label, error)
            return Effect.gen(function* () {
              yield* Queue.fail(destination, failure)
              yield* Queue.fail(all, failure)
            })
          },
          onSuccess: () =>
            Effect.gen(function* () {
              yield* Queue.end(destination)
              remaining -= 1
              if (remaining === 0) yield* Queue.end(all)
            }),
        }),
      )

    yield* Effect.forkScoped(pump(handle.stdout, stdout, 'stdout'))
    yield* Effect.forkScoped(pump(handle.stderr, stderr, 'stderr'))

    return {
      stdout: Stream.fromQueue(stdout),
      stderr: Stream.fromQueue(stderr),
      all: Stream.fromQueue(all),
    }
  })
}

function streamFailure(command: string, label: 'stdout' | 'stderr', cause: PlatformError.PlatformError): CommandError {
  return new CommandError({
    reason: 'stream',
    message: `${label}: ${cause.message}`,
    command,
  })
}

function spawnFailure(command: string, cause: PlatformError.PlatformError): CommandError {
  return new CommandError({ reason: 'spawn', message: cause.message, command })
}

function exitCodeOrFailure(handle: ChildProcessSpawner.ChildProcessHandle): Effect.Effect<number, never> {
  // A signal exit fails here because Node supplies code=null; the port's contract reports it as code 1.
  return handle.exitCode.pipe(
    Effect.map(Number),
    Effect.catch(() => Effect.succeed(1)),
  )
}

/**
 * No `shell`: `platformSpawnCommand` routes `.cmd` shims through `cmd.exe /c`. stdin 'ignore' gives an immediate EOF;
 * an open pipe would block a child that reads it forever. stderr is discarded by default because an unread pipe
 * wedges a chatty child once the OS buffer fills.
 */
function commandOptions(options: CommandSpawnOptions): ChildProcess.CommandOptions {
  return {
    cwd: options.cwd,
    env: options.env,
    extendEnv: options.extendEnv,
    windowsHide: options.windowsHide ?? true,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: options.pipeStderr === true ? 'pipe' : 'ignore',
    // Without this the upstream default may wait forever for a child that ignores SIGTERM.
    forceKillAfter: Duration.seconds(1),
  }
}

function makeCommandRun(spawner: ChildProcessSpawner.ChildProcessSpawner['Service']): CommandRun {
  return Effect.fn('CommandRunner.run')(function* (
    command: string,
    args: readonly string[],
    options: CommandRunOptions = {},
  ): Effect.fn.Return<CommandResult, CommandError> {
    const bin = which(command) ?? command
    const spawn = platformSpawnCommand(bin, args, process.platform)
    const attempt = Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner
          .spawn(ChildProcess.make(spawn.command, spawn.args, commandOptions(options)))
          .pipe(Effect.mapError(error => spawnFailure(spawn.command, error)))
        const outputs = yield* captureOutputs(handle, spawn.command)
        // Drain the unused streams so their queues do not retain the child's output.
        yield* Effect.forkScoped(Stream.runDrain(outputs.stderr).pipe(Effect.catch(() => Effect.void)))
        yield* Effect.forkScoped(Stream.runDrain(outputs.all).pipe(Effect.catch(() => Effect.void)))
        const stdout = yield* Stream.mkString(Stream.decodeText(outputs.stdout))
        const exitCode = yield* exitCodeOrFailure(handle)
        return { stdout, exitCode }
      }),
    )
    if (options.timeoutMs === undefined) return yield* attempt
    // When the deadline wins, `timeoutOption` awaits the interrupted run, so the child is already dead when the
    // timeout error is raised.
    const outcome = yield* attempt.pipe(Effect.timeoutOption(Duration.millis(options.timeoutMs)))
    if (Option.isNone(outcome)) {
      return yield* new CommandError({
        reason: 'timeout',
        message: `${spawn.command} timed out after ${options.timeoutMs}ms`,
        command: spawn.command,
      })
    }
    return outcome.value
  })
}

function makeCommandStart(spawner: ChildProcessSpawner.ChildProcessSpawner['Service']): CommandStart {
  return Effect.fn('CommandRunner.start')(function* (
    command: string,
    args: readonly string[],
    options: CommandStartOptions = {},
  ): Effect.fn.Return<CommandHandle, CommandError, Scope.Scope> {
    const bin = which(command) ?? command
    const spawn = platformSpawnCommand(bin, args, process.platform)
    const handle = yield* spawner
      .spawn(ChildProcess.make(spawn.command, spawn.args, commandOptions(options)))
      .pipe(Effect.mapError(error => spawnFailure(spawn.command, error)))
    const outputs = yield* captureOutputs(handle, spawn.command)
    const kill = Effect.flatMap(handle.isRunning, running =>
      running ? handle.kill({ forceKillAfter: Duration.seconds(1) }) : Effect.void,
    ).pipe(
      // Closing the caller's scope must stay quiet if the leader exited between the state check and the
      // process-group signal.
      Effect.catch(() => Effect.void),
    )
    return {
      pid: Number(handle.pid),
      exitCode: exitCodeOrFailure(handle),
      isRunning: handle.isRunning.pipe(Effect.catch(() => Effect.succeed(false))),
      stdout: outputs.stdout,
      stderr: outputs.stderr,
      all: outputs.all,
      kill,
    }
  })
}

export const CommandRunnerLive = Layer.effect(
  CommandRunner,
  Effect.map(ChildProcessSpawner.ChildProcessSpawner, spawner =>
    CommandRunner.of({ run: makeCommandRun(spawner), start: makeCommandStart(spawner) }),
  ),
)

type OutputQueue = Queue.Queue<Uint8Array, CommandError | Cause.Done<void>>

interface CommandOutputStreams {
  readonly stdout: Stream.Stream<Uint8Array, CommandError>
  readonly stderr: Stream.Stream<Uint8Array, CommandError>
  readonly all: Stream.Stream<Uint8Array, CommandError>
}

/**
 * Reads each official handle stream once and fans chunks out to independent
 * queues. That lets callers read stdout, stderr, and all without competing
 * readers while the scoped pumps keep each opened OS pipe draining.
 */
