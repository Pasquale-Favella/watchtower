import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'
import type * as Stream from 'effect/Stream'

export interface CommandSpawnOptions {
  readonly cwd?: string | undefined
  /** Replaces the inherited environment unless `extendEnv` is set. */
  readonly env?: Record<string, string | undefined> | undefined
  readonly extendEnv?: boolean | undefined
  /** Hides the console window on Windows; true by default. */
  readonly windowsHide?: boolean | undefined
  /**
   * Decides the child's descriptor only: `run` drains stderr and discards it, `start` exposes it.
   * False by default.
   */
  readonly pipeStderr?: boolean | undefined
}

export interface CommandRunOptions extends CommandSpawnOptions {
  /** Covers spawn, stdout and exit; no deadline when omitted. */
  readonly timeoutMs?: number | undefined
}

/** Without a deadline: one would kill a supervised child behind its supervisor. */
export type CommandStartOptions = CommandSpawnOptions

/** `stdout` is raw, never trimmed. */
export interface CommandResult {
  readonly stdout: string
  readonly exitCode: number
}

/**
 * `all` merges both pipes; without `pipeStderr` it is `stdout`. Each stream is built once, so two
 * readers of the same one split its chunks.
 */
export interface CommandHandle {
  /** `-1` when the platform reported none. */
  readonly pid: number
  /**
   * A signal death reports a non-zero code, not an error; it fails only when the child errored
   * before it ran.
   */
  readonly exitCode: Effect.Effect<number, CommandError>
  readonly isRunning: Effect.Effect<boolean>
  readonly stdout: Stream.Stream<Uint8Array, CommandError>
  /** Empty unless the call asked for `pipeStderr`. */
  readonly stderr: Stream.Stream<Uint8Array, CommandError>
  readonly all: Stream.Stream<Uint8Array, CommandError>
  /**
   * SIGTERM. A no-op on a child that already exited, because teardown must never fail the caller.
   */
  readonly kill: Effect.Effect<void>
}

/**
 * `spawn`: the child never ran. `timeout`: the deadline passed and the child was already killed.
 * `stream`: an output pipe failed mid-read.
 */
export class CommandError extends Schema.TaggedError<CommandError>()('CommandError', {
  reason: Schema.Literals(['spawn', 'timeout', 'stream']),
  message: Schema.String,
  command: Schema.String,
}) {}

/** `run` owns its scope; `start` uses the caller's. */
export type CommandRun = (
  command: string,
  args: readonly string[],
  options?: CommandRunOptions | undefined,
) => Effect.Effect<CommandResult, CommandError>

export type CommandStart = (
  command: string,
  args: readonly string[],
  options?: CommandStartOptions | undefined,
) => Effect.Effect<CommandHandle, CommandError, Scope.Scope>

const uninstalledStart: CommandStart = command =>
  Effect.fail(
    new CommandError({
      reason: 'spawn',
      message: 'CommandRunner.layerWithRunner was installed without a start implementation',
      command,
    }),
  )

export class CommandRunner extends Context.Service<
  CommandRunner,
  {
    readonly run: CommandRun
    readonly start: CommandStart
  }
>()('watchtower/agents/CommandRunner') {
  /** Without `startImpl`, `start` fails typed instead of throwing. */
  static readonly layerWithRunner = (
    runImpl: CommandRun,
    startImpl: CommandStart = uninstalledStart,
  ): Layer.Layer<CommandRunner> => Layer.succeed(CommandRunner, CommandRunner.of({ run: runImpl, start: startImpl }))
}

export interface RecordedCommandRun {
  readonly command: string
  readonly args: readonly string[]
  readonly options: CommandRunOptions
}

export interface RecordedCommandStart {
  readonly command: string
  readonly args: readonly string[]
  readonly options: CommandStartOptions
}

export function makeRecordingCommandRunner(
  respond: CommandRun,
  respondStart: CommandStart = uninstalledStart,
): {
  readonly layer: Layer.Layer<CommandRunner>
  readonly calls: Array<RecordedCommandRun>
  readonly starts: Array<RecordedCommandStart>
} {
  const calls: Array<RecordedCommandRun> = []
  const starts: Array<RecordedCommandStart> = []
  const layer = CommandRunner.layerWithRunner(
    (command, args, options = {}) => {
      calls.push({ command, args, options })
      return respond(command, args, options)
    },
    (command, args, options = {}) => {
      starts.push({ command, args, options })
      return respondStart(command, args, options)
    },
  )
  return { layer, calls, starts }
}
