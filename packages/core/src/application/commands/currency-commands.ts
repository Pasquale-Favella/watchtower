import type { ActiveCurrency } from '@watchtower/shared/schemas/fx'
import * as Effect from 'effect/Effect'
import type { SchemaError } from 'effect/Schema'
import * as Schema from 'effect/Schema'
import type { SqlError } from 'effect/sql/SqlError'

import { activeFromCachedRate, isValidCurrencyCode, USD_CURRENCY } from '../../analytics/projections/fx-calculation.js'
import { FxRates } from '../../ports/fx-rates.js'

export class CurrencyCommandValidationError extends Schema.TaggedError<CurrencyCommandValidationError>()(
  'CurrencyCommandValidationError',
  { message: Schema.Literals(['invalid ISO 4217 currency code']) },
) {}

const currencyCodeSchema = Schema.String.check(
  Schema.makeFilter(code => (isValidCurrencyCode(code) ? undefined : 'invalid ISO 4217 currency code')),
)
const decodeCurrencyCode = Schema.decodeUnknownEffect(currencyCodeSchema)

/** Reads the persisted display currency and its cached rate without fetching. */
export const queryActiveCurrency = Effect.fn('queryActiveCurrency')(function* (): Effect.fn.Return<
  ActiveCurrency,
  SqlError | SchemaError,
  FxRates
> {
  const rates = yield* FxRates
  const persistedCode = yield* rates.getDisplayCurrency()
  const code = isValidCurrencyCode(persistedCode) ? persistedCode : 'USD'
  if (code === 'USD') return { ...USD_CURRENCY }

  const cached = yield* rates.getCurrencyRate(code)
  return activeFromCachedRate(code, cached)
})

/** Validates and persists a display currency, then returns its cached state. */
export const selectDisplayCurrency = Effect.fn('selectDisplayCurrency')(function* (
  input: unknown,
): Effect.fn.Return<ActiveCurrency, CurrencyCommandValidationError | SqlError | SchemaError, FxRates> {
  const code = yield* decodeCurrencyCode(input).pipe(
    Effect.mapError(() => new CurrencyCommandValidationError({ message: 'invalid ISO 4217 currency code' })),
  )
  const rates = yield* FxRates
  yield* rates.setDisplayCurrency(code)
  return yield* queryActiveCurrency()
})
