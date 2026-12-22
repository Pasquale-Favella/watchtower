import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

/**
 * `in` frames travel from the agent to the driver and are replayed; `out` frames are asserted.
 * `delayMs` is the recorded gap, which replay ignores.
 */
export const TranscriptLine = Schema.Struct({
  dir: Schema.Literals(['in', 'out']),
  channel: Schema.optional(Schema.String),
  frame: Schema.optional(Schema.Unknown),
  delayMs: Schema.optional(Schema.Number),
  note: Schema.optional(Schema.String),
})
export type TranscriptLine = typeof TranscriptLine.Type

/** `source` is the 1-based line number in the fixture file. */
export type TranscriptEntry = TranscriptLine & { readonly source: number }

export interface Transcript {
  readonly name: string
  readonly lines: ReadonlyArray<TranscriptEntry>
}

export class TranscriptError extends Schema.TaggedError<TranscriptError>()('TranscriptError', {
  name: Schema.String,
  line: Schema.Number,
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

const decodeLine = Schema.decodeUnknownEffect(Schema.fromJsonString(TranscriptLine))

export const parseTranscript = Effect.fnUntraced(function* (name: string, text: string) {
  const lines: TranscriptEntry[] = []
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    if (raw.trim().length === 0) continue
    const line = yield* decodeLine(raw).pipe(
      Effect.mapError(
        cause =>
          new TranscriptError({
            name,
            line: index + 1,
            message: `Transcript ${name} line ${index + 1} is not a valid transcript frame.`,
            cause,
          }),
      ),
    )
    lines.push({ ...line, source: index + 1 })
  }
  return { name, lines } satisfies Transcript
})

const TRANSCRIPTS = new URL('../../fixtures/transcripts/', import.meta.url)

export const loadTranscript = Effect.fnUntraced(function* (relativePath: string) {
  const text = yield* Effect.tryPromise({
    try: () => readFile(fileURLToPath(new URL(relativePath, TRANSCRIPTS)), 'utf8'),
    catch: cause =>
      new TranscriptError({
        name: relativePath,
        line: 0,
        message: `Transcript ${relativePath} could not be read.`,
        cause,
      }),
  })
  return yield* parseTranscript(relativePath, text)
})
