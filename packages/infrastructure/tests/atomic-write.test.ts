import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import { describe, expect, it, observeSleeps } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as FileSystem from 'effect/FileSystem'
import * as PlatformError from 'effect/PlatformError'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import * as TestClock from 'effect/testing/TestClock'
import { afterEach, beforeEach } from 'vitest'

import { writeFileAtomic } from '../src/filesystem/atomic-write.js'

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
  it.effect('replaces the target with the full content and leaves no temporary file', () =>
    Effect.gen(function* () {
      const target = join(root, 'nested', 'settings.json')
      const committed = yield* run(writeFileAtomic(target, '{"a":1}\n', { makeDirectory: true }))
      expect(committed).toBe(true)
      expect(readFileSync(target, 'utf8')).toBe('{"a":1}\n')
      yield* run(writeFileAtomic(target, new TextEncoder().encode('second')))
      expect(readFileSync(target, 'utf8')).toBe('second')
      expect(temporaries(join(root, 'nested'))).toEqual([])
    }),
  )

  it.effect.skipIf(process.platform === 'win32')('keeps the mode of an existing file and applies an explicit one', () =>
    Effect.gen(function* () {
      const target = join(root, 'kept.json')
      writeFileSync(target, 'old')
      chmodSync(target, 0o640)
      yield* run(writeFileAtomic(target, 'new'))
      expect(statSync(target).mode & 0o777).toBe(0o640)

      const fresh = join(root, 'fresh.json')
      yield* run(writeFileAtomic(fresh, 'secret', { mode: 0o600 }))
      expect(statSync(fresh).mode & 0o777).toBe(0o600)
    }),
  )

  it.effect('removes the temporary file and keeps the old content when the write fails', () =>
    Effect.gen(function* () {
      const target = join(root, 'cache.json')
      writeFileSync(target, 'old')
      const exit = yield* Effect.exit(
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
    }),
  )

  it.effect('never exposes a partial file when interrupted mid-write', () =>
    Effect.gen(function* () {
      const target = join(root, 'cache.json')
      writeFileSync(target, 'old')
      const started = yield* Deferred.make()
      const release = yield* Deferred.make()
      const fiber = yield* Effect.forkChild(
        run(writeFileAtomic(target, 'new content'), fs => ({
          ...fs,
          open: (path, options) =>
            fs.open(path, options).pipe(
              Effect.map(handle => ({
                ...handle,
                writeAll: bytes =>
                  handle
                    .writeAll(bytes.subarray(0, 3))
                    .pipe(
                      Effect.andThen(Deferred.succeed(started, undefined)),
                      Effect.andThen(Deferred.await(release)),
                      Effect.andThen(handle.writeAll(bytes.subarray(3))),
                    ),
              })),
            ),
        })),
      )
      yield* Deferred.await(started)
      const interrupted = yield* Effect.forkChild(Fiber.interrupt(fiber), { startImmediately: true })
      expect(readFileSync(target, 'utf8')).toBe('old')
      yield* Deferred.succeed(release, undefined)
      yield* Fiber.join(interrupted)
      expect(Exit.hasInterrupts(yield* Fiber.await(fiber))).toBe(true)
      expect(readFileSync(target, 'utf8')).toBe('old')
      expect(temporaries()).toEqual([])
    }),
  )

  it.effect('writes a stream in order and keeps the old content when the stream fails', () =>
    Effect.gen(function* () {
      const target = join(root, 'export.bin')
      const chunks = Stream.make('one ', 'two').pipe(Stream.encodeText)
      yield* run(writeFileAtomic(target, chunks))
      expect(readFileSync(target, 'utf8')).toBe('one two')

      const error = yield* Effect.flip(run(writeFileAtomic(target, Stream.concat(chunks, Stream.fail(new Declined())))))
      expect(error).toBeInstanceOf(Declined)
      expect(readFileSync(target, 'utf8')).toBe('one two')
      expect(temporaries()).toEqual([])
    }),
  )

  it.effect('retries a rename that fails while the file is briefly locked', () =>
    observeSleeps(sleeps =>
      Effect.gen(function* () {
        const target = join(root, 'cache.json')
        for (const failure of [systemError('Busy', 'rename'), systemError('Unknown', 'rename', 'EPERM')]) {
          let renames = 0
          const fiber = yield* Effect.forkChild(
            run(writeFileAtomic(target, 'content ' + renames), fs => ({
              ...fs,
              rename: (from, to) => (++renames === 1 ? Effect.fail(failure) : fs.rename(from, to)),
            })),
          )
          yield* sleeps.awaitSleep('10 millis')
          yield* TestClock.adjust('10 millis')
          yield* Fiber.join(fiber)
          expect(renames).toBe(2)
          expect(readFileSync(target, 'utf8')).toBe('content 0')
          expect(temporaries()).toEqual([])
        }
      }),
    ),
  )

  it.effect('does not retry a permanent rename failure and removes the temporary file', () =>
    Effect.gen(function* () {
      const target = join(root, 'cache.json')
      writeFileSync(target, 'old')
      let renames = 0
      const error = yield* Effect.flip(
        run(writeFileAtomic(target, 'new'), fs => ({
          ...fs,
          rename: () => {
            renames++
            return Effect.fail(systemError('Unknown', 'rename', 'EXDEV'))
          },
        })),
      )
      expect(error).toMatchObject({ _tag: 'AtomicWriteError', operation: 'rename', path: target })
      expect(renames).toBe(1)
      expect(readFileSync(target, 'utf8')).toBe('old')
      expect(temporaries()).toEqual([])
    }),
  )

  it.effect('abandons the write when a checkpoint fails or the commit guard declines', () =>
    Effect.gen(function* () {
      const target = join(root, 'cache.json')
      writeFileSync(target, 'old')
      let checks = 0
      const checkpoint = Effect.suspend(() => (++checks === 2 ? Effect.fail(new Declined()) : Effect.void))
      const error = yield* Effect.flip(run(writeFileAtomic(target, 'new', { checkpoint })))
      expect(error).toBeInstanceOf(Declined)
      expect(yield* run(writeFileAtomic(target, 'new', { commitIf: Effect.succeed(false) }))).toBe(false)
      expect(readFileSync(target, 'utf8')).toBe('old')
      expect(temporaries()).toEqual([])
    }),
  )
})
