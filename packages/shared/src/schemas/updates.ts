import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

const writable = Schema.mutableKey
/** Release metadata added by ADR 0048; older producers omit it, which decodes to null. */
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
  /** The GitHub Release title of `latestVersion`. */
  releaseName: writable(nullableText),
  /** Sanitized plain text / markdown release notes produced in main (S3). Never raw HTML. */
  releaseNotes: writable(nullableText),
  /** ISO publish date of `latestVersion`. */
  releaseDate: writable(nullableText),
  /** ISO time of the last completed check. */
  checkedAt: writable(nullableText),
})
export type UpdateStatus = Schema.Schema.Type<typeof updateStatusSchema>

/** The running app's version string over `app:version`. */
export const appVersionSchema = Schema.String
export type AppVersion = Schema.Schema.Type<typeof appVersionSchema>
