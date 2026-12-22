import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import {
  CommandError,
  type CommandHandle,
  CommandRunner,
  type CommandStartOptions,
  makeRecordingCommandRunner,
} from '@watchtower/core/ports/process'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import { describe, expect, it } from 'vitest'

import { CommandRunnerLiveLayer } from '../src/agent-harnesses/command-runner-live.js'

function liveStart(command: string, args: readonly string[], options?: CommandStartOptions) {
  return Effect.gen(function* () {
    const runner = yield* CommandRunner
    return yield* runner.start(command, args, options)
  }).pipe(Effect.provide(CommandRunnerLiveLayer))
}

function startThrough(
  layer: Layer.Layer<CommandRunner>,
  command: string,
  args: readonly string[] = [],
  options?: CommandStartOptions,
): Effect.Effect<CommandHandle, CommandError> {
  return Effect.scoped(
    Effect.gen(function* () {
      const runner = yield* CommandRunner
      return yield* runner.start(command, args, options)
    }).pipe(Effect.provide(layer)),
  )
}

const node = (source: string, ...args: string[]): readonly string[] => ['-e', source, ...args]

/**
 * Publishes its pid to `argv[1]` and exits once the file `argv[2]` exists, so tests need no sleeps. `Atomics.wait`
 * keeps the wait free of CPU cost.
 */
const GATED =
  'const fs = require("node:fs"); fs.writeFileSync(process.argv[1], String(process.pid)); while (!fs.existsSync(process.argv[2])) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)'

function tempDir(): { path: string; cleanup: () => void } {
  const path = mkdtempSync(join(tmpdir(), 'watchtower-command-start-'))
  return { path, cleanup: () => rmSync(path, { force: true, recursive: true }) }
}

function gatedDir(): { pidFile: string; gateFile: string; cleanup: () => void } {
  const { path, cleanup } = tempDir()
  return { pidFile: join(path, 'pid'), gateFile: join(path, 'gate'), cleanup }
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

async function withParentEnv<T>(name: string, value: string, f: () => Promise<T>): Promise<T> {
  const previous = process.env[name]
  process.env[name] = value
  try {
    return await f()
  } finally {
    // `Reflect.deleteProperty` avoids the `no-dynamic-delete` lint warning.
    if (previous === undefined) Reflect.deleteProperty(process.env, name)
    else process.env[name] = previous
  }
}

describe('CommandRunner.start over a fake runner (no process is started)', () => {
  const stub: CommandHandle = {
    pid: 4321,
    exitCode: Effect.succeed(0),
    isRunning: Effect.succeed(true),
    stdout: Stream.empty,
    stderr: Stream.empty,
    all: Stream.empty,
    kill: Effect.void,
  }

  it('resolves the handle and records the call, passing the options through', async () => {
    const { layer, starts, calls } = makeRecordingCommandRunner(
      () => Effect.succeed({ stdout: '', exitCode: 0 }),
      () => Effect.succeed(stub),
    )
    const options = { cwd: '/tmp', env: { FOO: 'bar' }, extendEnv: true, pipeStderr: true }
    const handle = await Effect.runPromise(startThrough(layer, 'node', ['server.js'], options))
    expect(handle).toBe(stub)
    expect(starts).toEqual([{ command: 'node', args: ['server.js'], options }])
    expect(calls).toEqual([])
  })

  it('defaults the options to an empty object (no undefined envelope)', async () => {
    const { layer, starts } = makeRecordingCommandRunner(
      () => Effect.succeed({ stdout: '', exitCode: 0 }),
      () => Effect.succeed(stub),
    )
    await Effect.runPromise(startThrough(layer, 'node'))
    expect(starts[0]?.options).toEqual({})
  })

  it('a run-only fake fails `start` through the typed channel instead of throwing', async () => {
    const { layer } = makeRecordingCommandRunner(() => Effect.succeed({ stdout: '', exitCode: 0 }))
    const error = await Effect.runPromise(startThrough(layer, 'node').pipe(Effect.flip))
    expect(error).toBeInstanceOf(CommandError)
    expect(error._tag).toBe('CommandError')
    expect(error.reason).toBe('spawn')
    expect(error.message).toContain('without a start implementation')
  })

  it('the stream failure reason is expressible on the same tagged error', async () => {
    const error = new CommandError({ reason: 'stream', message: 'pipe aborted', command: 'node' })
    expect(error.reason).toBe('stream')
    expect(new CommandError({ reason: 'spawn', message: 'm', command: 'c' }).reason).toBe('spawn')
    expect(new CommandError({ reason: 'timeout', message: 'm', command: 'c' }).reason).toBe('timeout')
  })
})

describe('CommandRunner.start live layer (real child, scope-bound lifetime)', () => {
  it('hands back a live handle whose pid is the child the transport started', async () => {
    const { pidFile, gateFile, cleanup } = gatedDir()
    try {
      const observed = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* liveStart(process.execPath, node(GATED, pidFile, gateFile))
            const runningWhileGated = yield* handle.isRunning
            writeFileSync(gateFile, '')
            const exitCode = yield* handle.exitCode
            return { pid: handle.pid, runningWhileGated, runningAfterExit: yield* handle.isRunning, exitCode }
          }),
        ),
      )
      expect(observed.pid).toBe(await readChildPid(pidFile))
      expect(observed.runningWhileGated).toBe(true)
      expect(observed.exitCode).toBe(0)
      expect(observed.runningAfterExit).toBe(false)
    } finally {
      cleanup()
    }
  })

  it("`all` is a genuine merge: reading it never steals another stream's chunks", async () => {
    const child = node(
      'process.stdout.write("out-1\\n"); process.stderr.write("err-1\\n"); process.stdout.write("out-2\\n"); process.stderr.write("err-2\\n")',
    )
    const { stdout, stderr, all } = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* liveStart(process.execPath, child, { pipeStderr: true })
          const [all, stdout, stderr] = yield* Effect.all(
            [
              Stream.mkString(Stream.decodeText(handle.all)),
              Stream.mkString(Stream.decodeText(handle.stdout)),
              Stream.mkString(Stream.decodeText(handle.stderr)),
            ],
            { concurrency: 'unbounded' },
          )
          return { all, stdout, stderr }
        }),
      ),
    )
    expect(stdout).toBe('out-1\nout-2\n')
    expect(stderr).toBe('err-1\nerr-2\n')
    // The order is not asserted: two independent pumps race.
    expect(
      all
        .split('\n')
        .filter(line => line !== '')
        .sort(),
    ).toEqual(['err-1', 'err-2', 'out-1', 'out-2'])
    expect(all).toHaveLength(stdout.length + stderr.length)
  })

  it('without a stderr pipe there is nothing to merge, so `all` carries stdout', async () => {
    const child = node('process.stdout.write("only-stdout"); process.stderr.write("dropped")')
    const { all, stderr } = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* liveStart(process.execPath, child)
          // `stdout` is not read here: without a stderr pipe `all` and `stdout` are one pipe, so a second reader
          // would split it.
          const [all, stderr] = yield* Effect.all(
            [Stream.mkString(Stream.decodeText(handle.all)), Stream.mkString(Stream.decodeText(handle.stderr))],
            { concurrency: 'unbounded' },
          )
          return { all, stderr }
        }),
      ),
    )
    expect(all).toBe('only-stdout')
    expect(stderr).toBe('')
  })

  it('closing the scope kills the child (the pid is gone afterwards)', async () => {
    const { pidFile, gateFile, cleanup } = gatedDir()
    try {
      const pid = await Effect.runPromise(
        Effect.gen(function* () {
          const release = yield* Deferred.make<undefined>()
          const fiber = yield* Effect.forkChild(
            Effect.scoped(
              Effect.gen(function* () {
                yield* liveStart(process.execPath, node(GATED, pidFile, gateFile))
                yield* Deferred.await(release)
              }),
            ),
          )
          // A child killed before it started would prove nothing.
          const startedPid = yield* Effect.promise(() => readChildPid(pidFile))
          Deferred.doneUnsafe(release, Effect.succeed(undefined))
          yield* Fiber.join(fiber).pipe(Effect.exit)
          return startedPid
        }),
      )
      expect(await waitForDeath(pid)).toBe(true)
    } finally {
      cleanup()
    }
  })

  it('an abandoned fiber leaves no child behind', async () => {
    const { pidFile, gateFile, cleanup } = gatedDir()
    try {
      const { pid, exit } = await Effect.runPromise(
        Effect.gen(function* () {
          // The scope lives inside the fiber, so interrupting the fiber closes it.
          const fiber = yield* Effect.forkChild(
            Effect.scoped(
              Effect.gen(function* () {
                yield* liveStart(process.execPath, node(GATED, pidFile, gateFile))
                return yield* Effect.never
              }),
            ),
          )
          const startedPid = yield* Effect.promise(() => readChildPid(pidFile))
          yield* Fiber.interrupt(fiber)
          return { pid: startedPid, exit: yield* Fiber.join(fiber).pipe(Effect.exit) }
        }),
      )
      expect(Exit.isSuccess(exit)).toBe(false)
      expect(await waitForDeath(pid)).toBe(true)
    } finally {
      cleanup()
    }
  })

  it('`kill` resolves even when the child is already gone (teardown never throws)', async () => {
    const { pidFile, gateFile, cleanup } = gatedDir()
    try {
      const { exitCode, pid } = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* liveStart(process.execPath, node(GATED, pidFile, gateFile))
            const startedPid = yield* Effect.promise(() => readChildPid(pidFile))
            yield* handle.kill
            yield* handle.kill // Killing a dead child still succeeds.
            return { pid: startedPid, exitCode: yield* handle.exitCode }
          }),
        ),
      )
      // A signal death is reported as a non-zero code, never as a failure.
      expect(exitCode).not.toBe(0)
      expect(await waitForDeath(pid)).toBe(true)
    } finally {
      cleanup()
    }
  })

  it.skipIf(process.platform === 'win32')('maps a native signal exit to numeric code 1', async () => {
    const exitCode = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* liveStart(process.execPath, node('process.kill(process.pid, "SIGTERM")'))
          return yield* handle.exitCode
        }),
      ),
    )
    expect(exitCode).toBe(1)
  })

  it.skipIf(process.platform === 'win32')(
    'bounds cleanup when a child ignores SIGTERM',
    { timeout: 10_000 },
    async () => {
      const { path, cleanup } = tempDir()
      const pidFile = join(path, 'pid')
      try {
        const { exitCode, pid } = await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const handle = yield* liveStart(
                process.execPath,
                node(
                  'const fs = require("node:fs"); process.on("SIGTERM", () => {}); fs.writeFileSync(process.argv[1], String(process.pid)); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)',
                  pidFile,
                ),
              )
              const startedPid = yield* Effect.promise(() => readChildPid(pidFile))
              yield* handle.kill
              return { pid: startedPid, exitCode: yield* handle.exitCode }
            }),
          ),
        )
        expect(exitCode).toBe(1)
        expect(await waitForDeath(pid)).toBe(true)
      } finally {
        cleanup()
      }
    },
  )

  it('applies the PATH walk and the win32 shim, exactly as `run` does (§5.3)', async () => {
    // The name exists only on PATH, so exit 0 is reachable only when both the PATH walk and the win32 shim ran.
    const { path, cleanup } = tempDir()
    const name = 'wt-command-runner-start-probe'
    const win32 = process.platform === 'win32'
    writeFileSync(join(path, win32 ? `${name}.cmd` : name), win32 ? '@exit /b 0\n' : '#!/bin/sh\nexit 0\n', {
      mode: 0o755,
    })
    try {
      const exitCode = await withParentEnv('PATH', `${path}${delimiter}${process.env.PATH ?? ''}`, () =>
        Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const handle = yield* liveStart(name, [])
              return yield* handle.exitCode
            }),
          ),
        ),
      )
      expect(exitCode).toBe(0)
    } finally {
      cleanup()
    }
  })

  it('replaces the inherited environment unless extendEnv is set (the secret scrub)', async () => {
    // The ledger sidecar relies on replace semantics to scrub its environment. `PATH` is not asserted: Windows'
    // `spawn` re-injects the parent's `PATH` whatever `env` says.
    const child = node(
      'process.stdout.write(JSON.stringify({ child: process.env.WT_CHILD ?? null, parent: process.env.WT_PARENT_SECRET ?? null }))',
    )
    const stdout = await withParentEnv('WT_PARENT_SECRET', 'leaked', () =>
      Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* liveStart(process.execPath, child, { env: { WT_CHILD: 'kept' } })
            return yield* Stream.mkString(Stream.decodeText(handle.stdout))
          }),
        ),
      ),
    )
    expect(JSON.parse(stdout)).toEqual({ child: 'kept', parent: null })
  })

  it('surfaces a missing executable as CommandError reason spawn (POSIX ENOENT)', async () => {
    if (process.platform === 'win32') return
    const error = await Effect.runPromise(Effect.scoped(liveStart('watchtower-no-such-cli-9f3a', []).pipe(Effect.flip)))
    expect(error).toBeInstanceOf(CommandError)
    expect(error.reason).toBe('spawn')
  })

  it('waits for the OS spawn result and fails on an invalid cwd on every platform', async () => {
    const { path, cleanup } = tempDir()
    try {
      const error = await Effect.runPromise(
        Effect.scoped(liveStart(process.execPath, [], { cwd: join(path, 'missing-cwd') }).pipe(Effect.flip)),
      )
      expect(error).toBeInstanceOf(CommandError)
      expect(error.reason).toBe('spawn')
    } finally {
      cleanup()
    }
  })
})

describe('the stdio declaration reaches the OS (shared transport)', () => {
  it('captures buffered chunks when the child exits before stdout is consumed', async () => {
    const expected = Array.from({ length: 100 }, (_, index) => `chunk-${index}\n`).join('')
    const source = `for (let index = 0; index < 100; index += 1) process.stdout.write("chunk-" + index + "\\n")`
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* liveStart(process.execPath, node(source))
          const exitCode = yield* handle.exitCode
          const stdout = yield* Stream.mkString(Stream.decodeText(handle.stdout))
          return { stdout, exitCode }
        }),
      ),
    )
    expect(result).toEqual({ stdout: expected, exitCode: 0 })
  })

  // A regression here hangs instead of failing, so each case carries a deadline.
  it('a chatty stderr child cannot wedge a run', async () => {
    // `fs.writeSync`, not `process.stderr.write`: Node queues its own stderr writes and drops them at exit, so only
    // a synchronous write blocks on a full pipe. 4 MB is past any platform's pipe buffer.
    const child = node(
      'const fs = require("node:fs"); const chunk = "x".repeat(1024); for (let i = 0; i < 4096; i += 1) fs.writeSync(2, chunk); process.stdout.write("done")',
    )
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const runner = yield* CommandRunner
        return yield* runner.run(process.execPath, child, { timeoutMs: 20_000 })
      }).pipe(Effect.provide(CommandRunnerLiveLayer)),
    )
    expect(result).toEqual({ stdout: 'done', exitCode: 0 })
  })

  it('a child that reads stdin to EOF is not held open by an unwritten pipe', async () => {
    const child = node('process.stdin.resume(); process.stdin.on("end", () => process.stdout.write("eof"))')
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const runner = yield* CommandRunner
        return yield* runner.run(process.execPath, child, { timeoutMs: 20_000 })
      }).pipe(Effect.provide(CommandRunnerLiveLayer)),
    )
    expect(result).toEqual({ stdout: 'eof', exitCode: 0 })
  })

  // `start` has no deadline, so the test timeout is what catches a wedged child.
  it('a PIPED stderr nobody reads still cannot wedge the child (the drain policy)', { timeout: 30_000 }, async () => {
    const child = node(
      'const fs = require("node:fs"); const chunk = "x".repeat(1024); for (let i = 0; i < 4096; i += 1) fs.writeSync(2, chunk); process.stdout.write("done")',
    )
    const { stdout, exitCode } = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* liveStart(process.execPath, child, { pipeStderr: true })
          return {
            stdout: yield* Stream.mkString(Stream.decodeText(handle.stdout)),
            exitCode: yield* handle.exitCode,
          }
        }),
      ),
    )
    expect(stdout).toBe('done')
    expect(exitCode).toBe(0)
  })
})
