import * as Effect from 'effect/Effect'
import * as PlatformError from 'effect/PlatformError'
import * as Schema from 'effect/Schema'

import { type AtomicWriteError, FileWriter } from '@/core/ports/file-writer.js'

export class SaveSkillError extends Schema.TaggedError<SaveSkillError>()('SaveSkillError', {
  message: Schema.String,
}) {}

function saveSkillError(error: AtomicWriteError): SaveSkillError {
  const cause: unknown = error.cause
  const message =
    PlatformError.isPlatformError(cause) && cause.reason.cause instanceof Error
      ? cause.reason.cause.message
      : cause instanceof Error
        ? cause.message
        : error.message
  return new SaveSkillError({ message })
}

/** Create a skill's parent directory, then atomically write the dialog-approved file. */
export const saveSkill = Effect.fn('saveSkill')(function* (
  targetPath: string,
  content: string,
): Effect.fn.Return<string, SaveSkillError, FileWriter> {
  const writer = yield* FileWriter
  yield* writer.writeAtomic(targetPath, content, { makeDirectory: true }).pipe(Effect.mapError(saveSkillError))
  return targetPath
})
