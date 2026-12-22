import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

const writable = Schema.mutableKey
/** Older producers omit the release metadata, which decodes to null. */
const nullableText = Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed(null)))

export const updateStatusSchema = Schema.Struct({
  revision: writable(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  currentVersion: writable(Schema.String),
  latestVersion: writable(Schema.NullOr(Schema.String)),
  updateAvailable: writable(Schema.Boolean),
  tag: writable(Schema.NullOr(Schema.String)),
  phase: writable(
    Schema.Literals([
      'idle',
      'unsupported',
      'checking',
      'current',
      'available',
      'downloading',
      'ready',
      'installing',
      'error',
    ]),
  ),
  installSupported: writable(Schema.Boolean),
  progress: writable(
    Schema.NullOr(Schema.Number.check(Schema.isFinite(), Schema.isBetween({ minimum: 0, maximum: 100 }))),
  ),
  message: writable(Schema.NullOr(Schema.String)),
  releaseName: writable(nullableText),
  /** Sanitized in main: plain text or Markdown, never raw HTML. */
  releaseNotes: writable(nullableText),
  /** ISO publish date of `latestVersion`. */
  releaseDate: writable(nullableText),
  /** ISO time. */
  checkedAt: writable(nullableText),
})
export type UpdateStatus = Schema.Schema.Type<typeof updateStatusSchema>

export const appVersionSchema = Schema.String
export type AppVersion = Schema.Schema.Type<typeof appVersionSchema>
