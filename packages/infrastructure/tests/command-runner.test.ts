import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import {
  CommandError,
  type CommandResult,
  CommandRunner,
  type CommandRunOptions,
  makeRecordingCommandRunner,
} from '@watchtower/core/ports/process'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import type * as Layer from 'effect/Layer'
import * as TestClock from 'effect/testing/TestClock'
import { describe, expect, it } from 'vitest'

import { runClaudeAuthProbe } from '../src/agent-harnesses/auth-probe.js'
import { CommandRunnerLiveLayer } from '../src/agent-harnesses/command-runner-live.js'

function runThrough(
  layer: Layer.Layer<CommandRunner>,
  command: string,
  args: readonly string[],
  options?: CommandRunOptions,
): Effect.Effect<CommandResult, CommandError> {
  return Effect.gen(function* () {
    const runner = yield* CommandRunner
    return yield* runner.run(command, args, options)
  }).pipe(Effect.provide(layer))
}

function liveRun(command: string, args: readonly string[], options?: CommandRunOptions) {
  return runThrough(CommandRunnerLiveLayer, command, args, options)
}

function liveRunError(command: string, args: readonly string[], options?: CommandRunOptions) {
  return Effect.runPromise(liveRun(command, args, options).pipe(Effect.flip))
}

const node = (source: string, ...args: string[]): readonly string[] => ['-e', source, ...args]

/** The pid file is how a test observes the child, because the port does not return a pid. */
const HANGING_PIDFILE =
  'require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 3_600_000)'

const HANGING = node('setTimeout(() => {}, 3_600_000)')

function pidFileDir(): { path: string; cleanup: () => void } {
  const path = mkdtempSync(join(tmpdir(), 'watchtower-command-runner-'))
  return { path, cleanup: () => rmSync(path, { force: true, recursive: true }) }
}

/** The budget is generous so a loaded machine never decides the outcome. */
async function readChildPid(pidFile: string, timeoutMs = 30_000): Promise<number> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, 'utf8').trim())
      if (Number.isInteger(pid) && pid > 0) return pid
    }
    if (Date.now() > deadline) throw new Error(`child never published its pid to ${pidFile}`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitForDeath(pid: number, timeoutMs = 30_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  return false
}

describe('CommandRunner port (fake runner — no process is started)', () => {
  it('resolves stdout and the exit code, passing the spawn options through', async () => {
    const { layer, calls } = makeRecordingCommandRunner(() =>
      Effect.succeed({ stdout: '{"loggedIn":true}', exitCode: 0 } satisfies CommandResult),
    )
    const options = { cwd: '/tmp', env: { FOO: 'bar' }, extendEnv: true, windowsHide: false, timeoutMs: 1234 }
    const result = await Effect.runPromise(runThrough(layer, 'claude', ['auth', 'status', '--json'], options))
    expect(result).toEqual({ stdout: '{"loggedIn":true}', exitCode: 0 })
    expect(calls).toEqual([{ command: 'claude', args: ['auth', 'status', '--json'], options }])
  })

  it('defaults the options to an empty object (no undefined envelope)', async () => {
    const { layer, calls } = makeRecordingCommandRunner(() => Effect.succeed({ stdout: '', exitCode: 0 }))
    await Effect.runPromise(runThrough(layer, 'claude', []))
    expect(calls[0]?.options).toEqual({})
  })

  it('a non-zero exit is a SUCCESS with the code attached, never a failure', async () => {
    const { layer } = makeRecordingCommandRunner(() =>
      Effect.succeed({ stdout: '{"loggedIn":false}', exitCode: 1 } satisfies CommandResult),
    )
    const result = await Effect.runPromise(
      runThrough(layer, 'claude', ['auth', 'status', '--json'], { timeoutMs: 5000 }),
    )
    expect(result).toEqual({ stdout: '{"loggedIn":false}', exitCode: 1 })
  })

  it('surfaces a failure as the typed CommandError, never a throw', async () => {
    const { layer } = makeRecordingCommandRunner(() =>
      Effect.fail(new CommandError({ reason: 'spawn', message: 'spawn ENOENT', command: 'claude' })),
    )
    const error = await Effect.runPromise(runThrough(layer, 'claude', []).pipe(Effect.flip))
    expect(error).toBeInstanceOf(CommandError)
    expect(error._tag).toBe('CommandError')
    expect(error.reason).toBe('spawn')
    expect(error.message).toBe('spawn ENOENT')
  })
})

describe('CommandRunner live layer (effect/process, real child)', () => {
  it('captures stdout and the exit code of a successful run', async () => {
    const result = await Effect.runPromise(
      liveRun(process.execPath, node('process.stdout.write(JSON.stringify({ loggedIn: true }))')),
    )
    expect(result).toEqual({ stdout: '{"loggedIn":true}', exitCode: 0 })
  })

  it('resolves a non-zero exit with the code AND the stdout it still printed', async () => {
    const result = await Effect.runPromise(
      liveRun(process.execPath, node('process.stdout.write(JSON.stringify({ loggedIn: false })); process.exit(1)')),
    )
    expect(result).toEqual({ stdout: '{"loggedIn":false}', exitCode: 1 })
  })

  // On win32 the command goes through `cmd.exe /c`, which exists and reports a non-zero exit; POSIX surfaces a real
  // ENOENT.
  it.skipIf(process.platform === 'win32')(
    'maps a missing executable to CommandError reason spawn (POSIX ENOENT)',
    async () => {
      const error = await liveRunError('watchtower-no-such-cli-9f3a', [])
      expect(error).toBeInstanceOf(CommandError)
      expect(error.reason).toBe('spawn')
    },
  )

  it.skipIf(process.platform !== 'win32')(
    'a missing executable resolves as a cmd.exe non-zero exit under the win32 shim',
    async () => {
      const result = await Effect.runPromise(liveRun('watchtower-no-such-cli-9f3a', []))
      expect(result.exitCode).not.toBe(0)
      expect(result.stdout).toBe('')
    },
  )

  it('honors cwd, env and extendEnv', async () => {
    const result = await Effect.runPromise(
      liveRun(
        process.execPath,
        node('process.stdout.write([process.cwd(), process.env.WT_PROBE, process.env.PATH].join("|"))'),
        { cwd: process.cwd(), env: { WT_PROBE: 'probe-value' }, extendEnv: true },
      ),
    )
    expect(result.exitCode).toBe(0)
    const [cwd, probe, path] = result.stdout.split('|')
    expect(resolve(cwd ?? '').toLowerCase()).toBe(resolve(process.cwd()).toLowerCase())
    expect(probe).toBe('probe-value')
    expect(path).not.toBe('undefined')
  })

  it('the liveness probe itself is sound: a running child reads alive, a killed one does not', async () => {
    // Checks the detector the termination tests rely on, so a false "the child is dead" cannot pass.
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' })
    const pid = child.pid ?? 0
    try {
      expect(isAlive(pid)).toBe(true)
      child.kill('SIGTERM')
      expect(await waitForDeath(pid)).toBe(true)
    } finally {
      child.kill('SIGKILL')
    }
  })

  it('the deadline rides the Effect Clock and fails the run (TestClock)', async () => {
    // Zero wall time passes, so the timeout is the Effect Clock's and not a `setTimeout`.
    const program = liveRun(process.execPath, HANGING, { timeoutMs: 60_000 })
    const startedAt = Date.now()
    const error = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(program)
        yield* TestClock.adjust(Duration.seconds(60))
        return yield* Fiber.join(fiber).pipe(Effect.flip)
      }).pipe(Effect.provide(TestClock.layer())),
    )
    expect(error).toBeInstanceOf(CommandError)
    expect(error.reason).toBe('timeout')
    expect(Date.now() - startedAt).toBeLessThan(30_000)
  })

  it('a wall-clock deadline KILLS the child (the pid is gone afterwards)', async () => {
    const { path, cleanup } = pidFileDir()
    const pidFile = join(path, 'pid')
    try {
      // Long enough that the child has published its pid before the deadline fires.
      const error = await liveRunError(process.execPath, node(HANGING_PIDFILE, pidFile), { timeoutMs: 8_000 })
      expect(error).toBeInstanceOf(CommandError)
      expect(error.reason).toBe('timeout')
      expect(await waitForDeath(await readChildPid(pidFile))).toBe(true)
    } finally {
      cleanup()
    }
  })

  it('fiber interruption terminates the child too (not just the deadline)', async () => {
    const { path, cleanup } = pidFileDir()
    const pidFile = join(path, 'pid')
    try {
      const program = liveRun(process.execPath, node(HANGING_PIDFILE, pidFile))
      const pid = await Effect.runPromise(
        // An interrupted-before-start child would prove nothing.
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(program)
          const startedPid = yield* Effect.promise(() => readChildPid(pidFile))
          yield* Fiber.interrupt(fiber)
          return yield* Fiber.join(fiber).pipe(
            Effect.exit,
            Effect.map(exit => ({ exit, pid: startedPid })),
          )
        }),
      )
      expect(Exit.isSuccess(pid.exit)).toBe(false)
      expect(await waitForDeath(pid.pid)).toBe(true)
    } finally {
      cleanup()
    }
  })
})

describe('Claude auth probe over the port (no harness CLI is spawned)', () => {
  const PROBE = ['auth', 'status', '--json'] as const

  it('asks for the documented argv with the single-source deadline and maps loggedIn', async () => {
    const { layer, calls } = makeRecordingCommandRunner(() =>
      Effect.succeed({ stdout: JSON.stringify({ loggedIn: true, authMethod: 'oauth' }), exitCode: 0 }),
    )
    const status = await Effect.runPromise(runClaudeAuthProbe('claude', PROBE).pipe(Effect.provide(layer)))
    expect(status).toBe('configured')
    expect(calls).toEqual([{ command: 'claude', args: PROBE, options: { timeoutMs: 5000 } }])
  })

  it('collapses a port failure to unknown instead of failing the probe', async () => {
    const { layer } = makeRecordingCommandRunner(() =>
      Effect.fail(new CommandError({ reason: 'spawn', message: 'spawn claude ENOENT', command: 'claude' })),
    )
    await expect(Effect.runPromise(runClaudeAuthProbe('claude', PROBE).pipe(Effect.provide(layer)))).resolves.toBe(
      'unknown',
    )
  })

  it('collapses unparseable stdout to unknown', async () => {
    const { layer } = makeRecordingCommandRunner(() => Effect.succeed({ stdout: 'not json', exitCode: 0 }))
    await expect(Effect.runPromise(runClaudeAuthProbe('claude', PROBE).pipe(Effect.provide(layer)))).resolves.toBe(
      'unknown',
    )
  })

  it('reads a logged-out non-zero exit as unauthenticated, not as a failure', async () => {
    const { layer } = makeRecordingCommandRunner(() =>
      Effect.succeed({ stdout: JSON.stringify({ loggedIn: false }), exitCode: 1 }),
    )
    await expect(Effect.runPromise(runClaudeAuthProbe('claude', PROBE).pipe(Effect.provide(layer)))).resolves.toBe(
      'unauthenticated',
    )
  })

  it('the probe deadline still bounds a runner that ignores timeoutMs (TestClock)', async () => {
    // The probe's own Clock deadline must hold when the runner never settles.
    const { layer } = makeRecordingCommandRunner(() => Effect.never)
    const status = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(runClaudeAuthProbe('claude', PROBE).pipe(Effect.provide(layer)))
        yield* TestClock.adjust(5000)
        return yield* Fiber.join(fiber)
      }).pipe(Effect.provide(TestClock.layer())),
    )
    expect(status).toBe('unknown')
  })
})
