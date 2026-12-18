import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

// Shared by every owned SQLite store (ADR 0053). Queries are `SqlSchema` functions; these helpers turn the two
// failures `SqlSchema` adds (`SchemaError`, and `NoSuchElementError` from `findOne`/`findNonEmpty`) into the
// store's own error with a fixed message, so schema issue text never crosses a port. Each store wraps them once
// with its error constructor (workspace: `orInvalidData` / `orNotFound` in `workspace/store-support.ts`).

/** Replaces a `SchemaError` with `onInvalid(error)`; every other failure passes through unchanged. */
export const mapSchemaError =
  <E2>(onInvalid: (error: Schema.SchemaError) => E2) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, Exclude<E, Schema.SchemaError> | E2, R> =>
    Effect.catchIf(effect, Schema.isSchemaError, error => Effect.fail(onInvalid(error))) as Effect.Effect<
      A,
      Exclude<E, Schema.SchemaError> | E2,
      R
    >

/** Replaces the `NoSuchElementError` of `SqlSchema.findOne`/`findNonEmpty` with `onMissing()`; other failures pass through. */
export const mapNoSuchElement =
  <E2>(onMissing: () => E2) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, Exclude<E, Cause.NoSuchElementError> | E2, R> =>
    Effect.catchIf(effect, Cause.isNoSuchElementError, () => Effect.fail(onMissing())) as Effect.Effect<
      A,
      Exclude<E, Cause.NoSuchElementError> | E2,
      R
    >

/**
 * A reusable decoder for a value that enters the store untyped (a command from the worker protocol, page options),
 * failing with `onInvalid()` instead of the schema issue. Build it once at module level.
 */
export const decodeInputWith =
  <E2>(onInvalid: (error: Schema.SchemaError) => E2) =>
  <S extends Schema.Constraint>(schema: S) => {
    const decode = Schema.decodeUnknownEffect(schema)
    return (input: unknown): Effect.Effect<S['Type'], E2, S['DecodingServices']> =>
      mapSchemaError(onInvalid)(decode(input))
  }
