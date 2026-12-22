import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

export class AtomicWriteError extends Schema.TaggedError<AtomicWriteError>()('AtomicWriteError', {
  operation: Schema.Literals(['mkdir', 'open', 'write', 'sync', 'chmod', 'close', 'rename']),
  path: Schema.String,
  cause: Schema.Defect(),
}) {}

export type AtomicWriteOperation = AtomicWriteError['operation']

export interface FileWriteOptions {
  /** Without it an existing file keeps its mode and a new one gets the platform default. */
  readonly mode?: number
  readonly makeDirectory?: boolean
}

/** Readers see the old file or the new one, never a partial write. */
export class FileWriter extends Context.Service<
  FileWriter,
  {
    readonly writeAtomic: (
      path: string,
      data: string | Uint8Array,
      options?: FileWriteOptions,
    ) => Effect.Effect<void, AtomicWriteError>
  }
>()('watchtower/core/FileWriter') {}
