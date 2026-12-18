import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

/** A state file could not be replaced. `cause` is the platform error of the step that failed. */
export class AtomicWriteError extends Schema.TaggedError<AtomicWriteError>()('AtomicWriteError', {
  operation: Schema.Literals(['mkdir', 'open', 'write', 'sync', 'chmod', 'close', 'rename']),
  path: Schema.String,
  cause: Schema.Defect(),
}) {}

export type AtomicWriteOperation = AtomicWriteError['operation']

export interface FileWriteOptions {
  /** Permission bits for the file. Without it an existing file keeps its mode and a new one gets the platform default. */
  readonly mode?: number
  /** Creates the parent directory first. */
  readonly makeDirectory?: boolean
}

/**
 * Writes files that hold state (settings, skills, manifests) so readers see the old file or the new one, never a
 * partial write. Core code uses this port; infrastructure implements it with `writeFileAtomic`.
 */
export class FileWriter extends Context.Service<
  FileWriter,
  {
    /** Replaces `path` with `data` through a synced temporary file in the same directory and a rename. */
    readonly writeAtomic: (
      path: string,
      data: string | Uint8Array,
      options?: FileWriteOptions,
    ) => Effect.Effect<void, AtomicWriteError>
  }
>()('watchtower/core/FileWriter') {}
