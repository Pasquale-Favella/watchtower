import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

// `SqlSchema` failures become the store's own error with a fixed message, so schema issue text never crosses a port
// (ADR 0053).

export const mapSchemaError =
  <E2>(onInvalid: (error: Schema.SchemaError) => E2) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, Exclude<E, Schema.SchemaError> | E2, R> =>
    Effect.catchIf(effect, Schema.isSchemaError, error => Effect.fail(onInvalid(error))) as Effect.Effect<
      A,
      Exclude<E, Schema.SchemaError> | E2,
      R
    >

export const mapNoSuchElement =
  <E2>(onMissing: () => E2) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, Exclude<E, Cause.NoSuchElementError> | E2, R> =>
    Effect.catchIf(effect, Cause.isNoSuchElementError, () => Effect.fail(onMissing())) as Effect.Effect<
      A,
      Exclude<E, Cause.NoSuchElementError> | E2,
      R
    >

/** Build it once at module level. */
export const decodeInputWith =
  <E2>(onInvalid: (error: Schema.SchemaError) => E2) =>
  <S extends Schema.Constraint>(schema: S) => {
    const decode = Schema.decodeUnknownEffect(schema)
    return (input: unknown): Effect.Effect<S['Type'], E2, S['DecodingServices']> =>
      mapSchemaError(onInvalid)(decode(input))
  }
