import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as FileSystem from 'effect/FileSystem'
import * as PlatformError from 'effect/PlatformError'
import * as Schema from 'effect/Schema'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { writeFileAtomic } from '../src/infrastructure/filesystem/atomic-write.js'

let root = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'watchtower-atomic-write-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const temporaries = (directory = root) => readdirSync(directory).filter(name => name.endsWith('.tmp'))

function systemError(tag: PlatformError.SystemErrorTag, method: string, code?: string): PlatformError.PlatformError {
  return PlatformError.systemError({
    _tag: tag,
    module: 'FileSystem',
    method,
    cause: Object.assign(new Error(method + ' failed'), code ? { code } : {}),
  })
}

function run<A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem>,
  hook: (fs: FileSystem.FileSystem) => FileSystem.FileSystem = fs => fs,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* Effect.provideService(effect, FileSystem.FileSystem, hook(fs))
  }).pipe(Effect.provide(NodeFileSystem.layer))
}

class Declined extends Schema.TaggedError<Declined>()('Declined', {}) {}

describe('writeFileAtomic', () => {
  it('replaces the target with the full content and leaves no temporary file', async () => {
    const target = join(root, 'nested', 'settings.json')
    const committed = await Effect.runPromise(run(writeFileAtomic(target, '{"a":1}\n', { makeDirectory: true })))
    expect(committed).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe('{"a":1}\n')
    await Effect.runPromise(run(writeFileAtomic(target, new TextEncoder().encode('second'))))
    expect(readFileSync(target, 'utf8')).toBe('second')
    expect(temporaries(join(root, 'nested'))).toEqual([])
  })

  it.skipIf(process.platform === 'win32')(
    'keeps the mode of an existing file and applies an explicit one',
    async () => {
      const target = join(root, 'kept.json')
      writeFileSync(target, 'old')
      chmodSync(target, 0o640)
      await Effect.runPromise(run(writeFileAtomic(target, 'new')))
      expect(statSync(target).mode & 0o777).toBe(0o640)

      const fresh = join(root, 'fresh.json')
      await Effect.runPromise(run(writeFileAtomic(fresh, 'secret', { mode: 0o600 })))
      expect(statSync(fresh).mode & 0o777).toBe(0o600)
    },
  )

  it('removes the temporary file and keeps the old content when the write fails', async () => {
    const target = join(root, 'cache.json')
    writeFileSync(target, 'old')
    const exit = await Effect.runPromiseExit(
      run(writeFileAtomic(target, 'new'), fs => ({
        ...fs,
        open: (path, options) =>
          fs.open(path, options).pipe(
            Effect.map(handle => ({
              ...handle,
              writeAll: bytes =>
                handle
                  .writeAll(bytes.subarray(0, 1))
                  .pipe(Effect.andThen(Effect.fail(systemError('Unknown', 'writeAll')))),
            })),
          ),
      })),
    )
    expect(exit).toMatchObject({
      _tag: 'Failure',
      cause: { reasons: [{ error: { _tag: 'AtomicWriteError', operation: 'write' } }] },
    })
    expect(readFileSync(target, 'utf8')).toBe('old')
    expect(temporaries()).toEqual([])
  })

  it('never exposes a partial file when interrupted mid-write', async () => {
    const target = join(root, 'cache.json')
    writeFileSync(target, 'old')
    let startWrite!: () => void
    let releaseWrite!: () => void
    const started = new Promise<void>(resolve => (startWrite = resolve))
    const fiber = Effect.runFork(
      run(writeFileAtomic(target, 'new content'), fs => ({
        ...fs,
        open: (path, options) =>
          fs.open(path, options).pipe(
            Effect.map(handle => ({
              ...handle,
              writeAll: bytes =>
                handle.writeAll(bytes.subarray(0, 3)).pipe(
                  Effect.andThen(
                    Effect.promise(
                      () =>
                        new Promise<void>(resolve => {
                          releaseWrite = resolve
                          startWrite()
                        }),
                    ),
                  ),
                  Effect.andThen(handle.writeAll(bytes.subarray(3))),
                ),
            })),
          ),
      })),
    )
    await started
    const interrupted = Effect.runPromise(Fiber.interrupt(fiber))
    expect(readFileSync(target, 'utf8')).toBe('old')
    releaseWrite()
    await interrupted
    expect(Exit.hasInterrupts(await Effect.runPromise(Fiber.await(fiber)))).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe('old')
    expect(temporaries()).toEqual([])
  })

  it('retries a rename that fails while the file is briefly locked', async () => {
    const target = join(root, 'cache.json')
    for (const failure of [systemError('Busy', 'rename'), systemError('Unknown', 'rename', 'EPERM')]) {
      let renames = 0
      await Effect.runPromise(
        run(writeFileAtomic(target, 'content ' + renames), fs => ({
          ...fs,
          rename: (from, to) => (++renames === 1 ? Effect.fail(failure) : fs.rename(from, to)),
        })),
      )
      expect(renames).toBe(2)
      expect(readFileSync(target, 'utf8')).toBe('content 0')
      expect(temporaries()).toEqual([])
    }
  })

  it('does not retry a permanent rename failure and removes the temporary file', async () => {
    const target = join(root, 'cache.json')
    writeFileSync(target, 'old')
    let renames = 0
    const error = await Effect.runPromise(
      Effect.flip(
        run(writeFileAtomic(target, 'new'), fs => ({
          ...fs,
          rename: () => {
            renames++
            return Effect.fail(systemError('Unknown', 'rename', 'EXDEV'))
          },
        })),
      ),
    )
    expect(error).toMatchObject({ _tag: 'AtomicWriteError', operation: 'rename', path: target })
    expect(renames).toBe(1)
    expect(readFileSync(target, 'utf8')).toBe('old')
    expect(temporaries()).toEqual([])
  })

  it('abandons the write when a checkpoint fails or the commit guard declines', async () => {
    const target = join(root, 'cache.json')
    writeFileSync(target, 'old')
    let checks = 0
    const checkpoint = Effect.suspend(() => (++checks === 2 ? Effect.fail(new Declined()) : Effect.void))
    const error = await Effect.runPromise(Effect.flip(run(writeFileAtomic(target, 'new', { checkpoint }))))
    expect(error).toBeInstanceOf(Declined)
    expect(await Effect.runPromise(run(writeFileAtomic(target, 'new', { commitIf: Effect.succeed(false) })))).toBe(
      false,
    )
    expect(readFileSync(target, 'utf8')).toBe('old')
    expect(temporaries()).toEqual([])
  })
})
