import * as Schema from 'effect/Schema'

const writable = Schema.mutableKey

/**
 * A union, so a success without a path fails validation instead of showing as `Exported to
 * undefined.`
 */
const exportSuccess = Schema.Struct({
  ok: writable(Schema.Literal(true)),
  path: writable(Schema.String),
})
const exportFailure = Schema.Struct({
  ok: writable(Schema.Literal(false)),
  error: writable(Schema.String),
})
const exportCancelled = Schema.Struct({
  ok: writable(Schema.Literal(false)),
  cancelled: writable(Schema.Literal(true)),
})

export const exportResultSchema = Schema.Union([exportSuccess, exportFailure, exportCancelled])
export type ExportResult = Schema.Schema.Type<typeof exportResultSchema>
