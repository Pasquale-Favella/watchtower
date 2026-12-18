import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

// Ledger snapshot reads (ADR 0053) run several statements in one read transaction for a consistent view, and
// decode only after it commits, so a large schema pass never holds the SQLite connection. The statements return
// raw rows; `decodeMaterializedRows(Result)` is the `SqlSchema.findAll` that decodes them afterwards, with the
// same `SchemaError` a direct query would raise. A single-statement read is a plain `SqlSchema` query instead.

const materializedRows = Schema.declare((input: unknown): input is ReadonlyArray<unknown> => Array.isArray(input))

/** Decodes rows already read inside a transaction into a mutable array of `Result`. Build it once per layer. */
export const decodeMaterializedRows = <S extends Schema.Constraint>(Result: S) =>
  SqlSchema.findAll({ Request: materializedRows, Result, execute: rows => Effect.succeed(rows) })

/** The row schema of an array field of a snapshot struct schema (`ledgerViewDataSchema.fields.sessions`). */
export const rowSchemaOf = <S extends Schema.Constraint>(field: Schema.mutable<Schema.$Array<S>>): S =>
  field.schema.value
