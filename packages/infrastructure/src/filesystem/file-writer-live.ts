import { FileWriter } from '@watchtower/core/ports/file-writer'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'

import { writeFileAtomic } from './atomic-write.js'

/** {@link FileWriter} over the platform FileSystem, with `writeFileAtomic`'s temp-file, sync and rename. */
export const FileWriterLive: Layer.Layer<FileWriter, never, FileSystem.FileSystem> = Layer.effect(
  FileWriter,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return FileWriter.of({
      writeAtomic: Effect.fn('FileWriter.writeAtomic')((path, data, options) =>
        writeFileAtomic(path, data, options).pipe(Effect.asVoid, Effect.provideService(FileSystem.FileSystem, fs)),
      ),
    })
  }),
)
