import { createHash } from 'node:crypto'
import { join } from 'node:path'

import { FileWriter } from '@watchtower/core/ports/file-writer'
import {
  type AddedDesignFile,
  DESIGN_FILE_MAX_BYTES,
  type DesignFileName,
} from '@watchtower/shared/schemas/design-file'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

import { type FontFile, readFontFile } from './font-file.js'

export class DesignFileError extends Schema.TaggedError<DesignFileError>()('DesignFileError', {
  code: Schema.Literals(['unsupported', 'not-found', 'io']),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

function imageExtension(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg'
  const head = bytes.toString('latin1', 0, 12)
  if (/^GIF8[79]a/.test(head)) return 'gif'
  if (/^RIFF.{4}WEBP$/s.test(head)) return 'webp'
  if (/^.{4}ftypavi[fs]$/s.test(head)) return 'avif'
  const text = bytes.toString('utf8', 0, 4096).replaceAll(/<!--.*?-->/gs, '')
  return /^\uFEFF?\s*(?:<\?xml[^>]*>\s*)?(?:<!doctype[^>[]*(?:\[[^\]]*\]\s*)?>\s*)?<svg[\s/>]/i.test(text)
    ? 'svg'
    : null
}

/** Images and fonts of designs. None is ever removed, because an older version of a screen may show it. */
export class DesignFiles extends Context.Service<
  DesignFiles,
  {
    readonly add: (bytes: Buffer) => Effect.Effect<AddedDesignFile, DesignFileError>
    readonly read: (name: DesignFileName) => Effect.Effect<Uint8Array, DesignFileError>
  }
>()('watchtower/infrastructure/DesignFiles') {
  static readonly layer = (directory: string) =>
    Layer.effect(
      DesignFiles,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const writer = yield* FileWriter
        const io = (cause: unknown) => new DesignFileError({ code: 'io', cause })

        const identify = Effect.fnUntraced(function* (bytes: Buffer) {
          if (bytes.length > DESIGN_FILE_MAX_BYTES) return yield* new DesignFileError({ code: 'unsupported' })
          const image = imageExtension(bytes)
          if (image !== null) return { extension: image, font: null }
          const font: FontFile | null = yield* Effect.tryPromise({
            try: () => readFontFile(bytes),
            catch: cause => new DesignFileError({ code: 'unsupported', cause }),
          })
          if (!font) return yield* new DesignFileError({ code: 'unsupported' })
          return { extension: font.extension, font }
        })

        return DesignFiles.of({
          add: Effect.fn('DesignFiles.add')(function* (bytes) {
            const { extension, font } = yield* identify(bytes)
            const name = `${createHash('sha256').update(bytes).digest('hex')}.${extension}`
            const path = join(directory, name)
            if (!(yield* fs.exists(path).pipe(Effect.mapError(io))))
              yield* writer.writeAtomic(path, bytes, { mode: 0o600, makeDirectory: true }).pipe(Effect.mapError(io))
            return {
              name,
              font: font && { family: font.family, face: { file: name, weight: font.weight, style: font.style } },
            }
          }),
          read: Effect.fn('DesignFiles.read')(function* (name) {
            return yield* fs
              .readFile(join(directory, name))
              .pipe(
                Effect.mapError(cause =>
                  cause.reason._tag === 'NotFound' ? new DesignFileError({ code: 'not-found' }) : io(cause),
                ),
              )
          }),
        })
      }),
    )
}
