import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as PlatformError from 'effect/PlatformError'
import * as Stream from 'effect/Stream'
import JSZip from 'jszip'
import { afterEach } from 'vitest'

import { ensureZipSuffix, exportStamp, zipExportFolder } from '../src/export-zip.js'

describe('export-zip', () => {
  const bases: string[] = []

  afterEach(() => {
    for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true })
  })

  function freshBase(): string {
    const base = mkdtempSync(join(tmpdir(), 'wt-export-zip-'))
    bases.push(base)
    return base
  }

  it('formats the local timestamp slug as YYYYMMDD-HHmmss', () => {
    expect(exportStamp(new Date(2026, 9, 21, 9, 59, 7))).toBe('20261021-095907')
  })

  it('accepts bare save-dialog paths and keeps real zip paths', () => {
    expect(ensureZipSuffix('C:\\x\\a')).toBe('C:\\x\\a.zip')
    expect(ensureZipSuffix('C:\\x\\a.zip')).toBe('C:\\x\\a.zip')
    expect(ensureZipSuffix('C:\\x\\a.ZIP')).toBe('C:\\x\\a.ZIP')
    expect(ensureZipSuffix('C:\\x\\a.zipx')).toBe('C:\\x\\a.zipx.zip')
  })

  it('atomically replaces a previous archive with one top-level folder', async () => {
    const base = freshBase()
    const topName = 'watchtower-export-20261021-095907'
    const staging = join(base, topName)
    mkdirSync(staging)
    writeFileSync(join(staging, 'daily.csv'), '€,à\r\n1,one')
    writeFileSync(join(staging, 'README.txt'), 'hello')
    writeFileSync(join(staging, '.watchtower-export'), '')

    const target = join(base, 'nested', `${topName}.zip`)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, await new JSZip().file('previous.txt', 'previous').generateAsync({ type: 'nodebuffer' }))
    const returned = await Effect.runPromise(
      zipExportFolder(staging, target, topName).pipe(Effect.provide(NodeFileSystem.layer)),
    )

    expect(returned).toBe(target)
    expect(existsSync(target)).toBe(true)
    const zip = await JSZip.loadAsync(readFileSync(target))
    expect(Object.keys(zip.files).sort()).toEqual(
      ['.watchtower-export', 'README.txt', 'daily.csv'].map(name => `${topName}/${name}`),
    )
    expect(await zip.file(`${topName}/daily.csv`)?.async('string')).toBe('€,à\r\n1,one')
    expect(await zip.file(`${topName}/README.txt`)?.async('string')).toBe('hello')
  })

  it('preserves the previous archive and removes the temp file when replacement fails', async () => {
    const base = freshBase()
    const topName = 'watchtower-export-20261021-095907'
    const staging = join(base, topName)
    mkdirSync(staging)
    writeFileSync(join(staging, 'daily.csv'), '1,one')

    const target = join(base, 'nested', `${topName}.zip`)
    mkdirSync(dirname(target))
    const previousArchive = Buffer.from('previous archive')
    writeFileSync(target, previousArchive)
    const renameFailureLayer = Layer.effect(
      FileSystem.FileSystem,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        return FileSystem.FileSystem.of({
          ...fs,
          rename: () =>
            Effect.fail(
              PlatformError.systemError({
                _tag: 'Unknown',
                module: 'FileSystem',
                method: 'rename',
                cause: new Error('simulated rename failure'),
              }),
            ),
        })
      }),
    ).pipe(Layer.provideMerge(NodeFileSystem.layer))

    await expect(
      Effect.runPromise(zipExportFolder(staging, target, topName).pipe(Effect.provide(renameFailureLayer))),
    ).rejects.toMatchObject({
      _tag: 'ExportZipError',
      cause: expect.objectContaining({
        _tag: 'AtomicWriteError',
        operation: 'rename',
        cause: expect.objectContaining({
          reason: expect.objectContaining({
            cause: expect.objectContaining({ message: 'simulated rename failure' }),
          }),
        }),
      }),
    })

    expect(readFileSync(target)).toEqual(previousArchive)
    expect(
      readdirSync(dirname(target)).filter(name => name.startsWith(`${basename(target)}.`) && name.endsWith('.tmp')),
    ).toEqual([])
  })

  it.effect('compresses nested files under forward-slash UTF-8 names stamped with local time', () =>
    Effect.gen(function* () {
      const base = freshBase()
      const staging = join(base, 'staging')
      mkdirSync(join(staging, 'più'), { recursive: true })
      const contents = 'model,cost\n'.repeat(50_000)
      writeFileSync(join(staging, 'più', 'attività €.csv'), contents)
      const target = join(base, 'export.zip')

      const before = new Date()
      yield* zipExportFolder(staging, target, 'top').pipe(Effect.provide(NodeFileSystem.layer))

      const bytes = readFileSync(target)
      expect(bytes.byteLength).toBeLessThan(contents.length / 10)
      const zip = yield* Effect.promise(() => JSZip.loadAsync(bytes, { checkCRC32: true }))
      expect(Object.keys(zip.files)).toEqual(['top/più/attività €.csv'])
      const entry = zip.file('top/più/attività €.csv') ?? (yield* Effect.die('missing entry'))
      expect(yield* Effect.promise(() => entry.async('string'))).toBe(contents)
      // jszip reads the stored wall-clock fields back as UTC.
      const storedAsLocal = entry.date.getTime() + before.getTimezoneOffset() * 60_000
      expect(Math.abs(storedAsLocal - before.getTime())).toBeLessThan(60_000)
    }),
  )

  const withStream = (stream: (fs: FileSystem.FileSystem) => FileSystem.FileSystem['stream']) =>
    Layer.effect(
      FileSystem.FileSystem,
      Effect.map(FileSystem.FileSystem, fs => FileSystem.FileSystem.of({ ...fs, stream: stream(fs) })),
    ).pipe(Layer.provide(NodeFileSystem.layer))

  it.effect('fails with the read error and keeps the previous archive when a staged file cannot be read', () =>
    Effect.gen(function* () {
      const base = freshBase()
      const staging = join(base, 'staging')
      mkdirSync(staging)
      for (const name of ['a.csv', 'b.csv', 'c.csv']) writeFileSync(join(staging, name), name.repeat(100_000))
      const target = join(base, 'export.zip')
      writeFileSync(target, 'previous')
      const unreadable = PlatformError.systemError({ _tag: 'BadResource', module: 'FileSystem', method: 'read' })

      const error = yield* Effect.flip(
        zipExportFolder(staging, target, 'top').pipe(
          Effect.provide(
            withStream(
              fs => (path, options) =>
                basename(path) === 'b.csv'
                  ? Stream.concat(fs.stream(path, { ...options, bytesToRead: 1000 }), Stream.fail(unreadable))
                  : fs.stream(path, options),
            ),
          ),
        ),
      )

      expect(error).toMatchObject({ _tag: 'ExportZipError', cause: unreadable })
      expect(readFileSync(target, 'utf8')).toBe('previous')
      expect(readdirSync(base).sort()).toEqual(['export.zip', 'staging'])
    }),
  )

  it.effect('stops on interruption, closing the staged files and removing the temp file', () =>
    Effect.gen(function* () {
      const base = freshBase()
      const staging = join(base, 'staging')
      mkdirSync(staging)
      writeFileSync(join(staging, 'daily.csv'), '1,one')
      const target = join(base, 'export.zip')
      const reading = yield* Deferred.make()
      const closed = yield* Deferred.make()
      const stalledRead = Stream.fromEffect(
        Deferred.succeed(reading, undefined).pipe(Effect.andThen(Effect.never)),
      ).pipe(Stream.ensuring(Deferred.succeed(closed, undefined)))

      const fiber = yield* Effect.forkChild(
        zipExportFolder(staging, target, 'top').pipe(Effect.provide(withStream(() => () => stalledRead))),
      )
      yield* Deferred.await(reading)
      expect(readdirSync(base).filter(name => name.endsWith('.tmp'))).toHaveLength(1)
      yield* Fiber.interrupt(fiber)

      expect(Exit.hasInterrupts(yield* Fiber.await(fiber))).toBe(true)
      expect(yield* Deferred.isDone(closed)).toBe(true)
      expect(readdirSync(base)).toEqual(['staging'])
    }),
  )
})
