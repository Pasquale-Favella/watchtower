import { join, sep } from 'node:path'
import type { Readable } from 'node:stream'

import * as NodeStream from '@effect/platform-node/NodeStream'
import { writeFileAtomic } from '@watchtower/infrastructure/filesystem/atomic-write'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import JSZip from 'jszip'

export class ExportZipError extends Schema.TaggedError<ExportZipError>()('ExportZipError', {
  cause: Schema.Defect(),
}) {}

const zipError = (cause: unknown): ExportZipError => new ExportZipError({ cause })

export function exportStamp(date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const day = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
  const time = `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  return `${day}-${time}`
}

export function ensureZipSuffix(target: string): string {
  return target.toLowerCase().endsWith('.zip') ? target : `${target}.zip`
}

/** ZIP timestamps are local wall-clock time, but jszip writes the date's UTC fields. */
const zipEntryDate = (date: Date): Date => new Date(date.getTime() - date.getTimezoneOffset() * 60_000)

const closeReadable = (readable: Readable) =>
  Effect.callback(resume => {
    if (readable.closed) return resume(Effect.void)
    readable.once('close', () => resume(Effect.void))
    readable.destroy()
  })

const zipContents = Effect.fnUntraced(function* (staging: string, topName: string) {
  const fs = yield* FileSystem.FileSystem
  const names = yield* fs.readDirectory(staging, { recursive: true }).pipe(Effect.mapError(zipError))
  const date = zipEntryDate(new Date())
  const zip = new JSZip()
  const readFailure = yield* Deferred.make<never, ExportZipError>()
  for (const name of names) {
    const path = join(staging, name)
    const info = yield* fs.stat(path).pipe(Effect.mapError(zipError))
    if (info.type !== 'File') continue
    // jszip loses an input error raised while it is paused and then never ends, so it must not see one.
    const contents = fs
      .stream(path)
      .pipe(
        Stream.catch(cause =>
          Stream.fromEffect(Deferred.fail(readFailure, zipError(cause)).pipe(Effect.andThen(Effect.never))),
        ),
      )
    const source = yield* Effect.acquireRelease(NodeStream.toReadable(contents), closeReadable)
    zip.file(`${topName}/${name.split(sep).join('/')}`, source, { createFolders: false, date })
  }
  return NodeStream.fromReadable({
    evaluate: () => zip.generateNodeStream({ compression: 'DEFLATE', streamFiles: true }),
    onError: zipError,
  }).pipe(Stream.interruptWhen(Deferred.await(readFailure)))
})

export const zipExportFolder = Effect.fn('zipExportFolder')(function* (
  staging: string,
  zipTarget: string,
  topName: string,
): Effect.fn.Return<string, ExportZipError, FileSystem.FileSystem> {
  yield* writeFileAtomic(zipTarget, Stream.unwrap(zipContents(staging, topName)), { makeDirectory: true }).pipe(
    Effect.catchTag('AtomicWriteError', error => Effect.fail(zipError(error))),
  )
  return zipTarget
})
