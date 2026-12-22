import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

// Snapshot reads run several statements in one transaction and decode only after it commits, so a large schema pass
// never holds the SQLite connection (ADR 0053).
const materializedRows = Schema.declare((input: unknown): input is ReadonlyArray<unknown> => Array.isArray(input))

/** Build it once per layer. */
export const decodeMaterializedRows = <S extends Schema.Constraint>(Result: S) =>
  SqlSchema.findAll({ Request: materializedRows, Result, execute: rows => Effect.succeed(rows) })

export const rowSchemaOf = <S extends Schema.Constraint>(field: Schema.mutable<Schema.$Array<S>>): S =>
  field.schema.value
