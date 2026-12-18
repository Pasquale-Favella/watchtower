import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

/**
 * One recorded frame. `in` frames travel from the agent to the driver and are replayed; `out` frames travel from the
 * driver to the agent and are asserted. `channel` separates the kinds of traffic a peer carries (JSON-RPC peers use one
 * channel; the Claude SDK peer separates messages, canUseTool callbacks and control calls). `delayMs` is the recorded
 * gap before the frame; replay ignores it. `note` is a free comment for readers of the fixture.
 */
export const TranscriptLine = Schema.Struct({
  dir: Schema.Literals(['in', 'out']),
  channel: Schema.optional(Schema.String),
  frame: Schema.optional(Schema.Unknown),
  delayMs: Schema.optional(Schema.Number),
  note: Schema.optional(Schema.String),
})
export type TranscriptLine = typeof TranscriptLine.Type

/** A parsed line with its 1-based line number in the fixture file. */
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

/** Parses an NDJSON transcript. Blank lines are skipped; line numbers in errors are 1-based. */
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

/** Loads `tests/fixtures/transcripts/<relativePath>`. */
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
