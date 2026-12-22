import { FxRates } from '@watchtower/core/ports/fx-rates'
export { FxRates } from '@watchtower/core/ports/fx-rates'
import {
  activeFromCachedRate,
  isValidCurrencyCode,
  resolveSymbol,
  USD_CURRENCY,
} from '@watchtower/core/analytics/projections/fx-calculation'
import type { ActiveCurrency } from '@watchtower/shared/schemas/fx'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import type { SchemaError } from 'effect/Schema'
import * as Schema from 'effect/Schema'
import type { SqlError } from 'effect/sql/SqlError'

import { fetchJsonWithRetry, HttpFetch } from '../ingestion/fetch-utils.js'

export {
  convertCost,
  formatCost,
  getFractionDigits,
  isValidCurrencyCode,
  listCurrencies,
  roundForActiveCurrency,
} from '@watchtower/core/analytics/projections/fx-calculation'
export type { ActiveCurrency, CurrencyOption } from '@watchtower/shared/schemas/fx'

/**
 * Stored costs stay in USD; conversion happens only at display and export (ADR 0009). A failed fetch falls back to
 * the last cached rate, then to USD.
 */

export const FX_CACHE_TTL_MS = 24 * 60 * 60 * 1000

const FRANKFURTER_URL = 'https://api.frankfurter.app/latest?from=USD&to='
// A rate outside this band is a parser bug or a tampered response, so it never multiplies displayed costs.
const MIN_VALID_FX_RATE = 0.0001
const MAX_VALID_FX_RATE = 1_000_000

const frankfurterResponseSchema = Schema.Struct({
  rates: Schema.Record(Schema.String, Schema.Unknown),
})
const decodeFrankfurterResponse = Schema.decodeUnknownEffect(frankfurterResponseSchema)
const fxRateSchema = Schema.Finite.check(Schema.isBetween({ minimum: MIN_VALID_FX_RATE, maximum: MAX_VALID_FX_RATE }))
const decodeFxRate = Schema.decodeUnknownEffect(fxRateSchema)

export function isRateStale(updatedAt: string | undefined, now = Date.now()): boolean {
  if (!updatedAt) return true
  const t = Date.parse(updatedAt)
  if (!Number.isFinite(t)) return true
  return now - t > FX_CACHE_TTL_MS
}

export interface RefreshFxRateEffectOptions {
  now?: () => number
  timeoutMs?: number
}

/** A failed or invalid fetch falls back to the cached rate; SQL and schema failures propagate. */
export const refreshFxRateWithRates = Effect.fnUntraced(function* (
  code: string,
  options: RefreshFxRateEffectOptions = {},
): Effect.fn.Return<ActiveCurrency, SqlError | SchemaError, HttpFetch | FxRates> {
  const safe = isValidCurrencyCode(code) ? code : 'USD'
  if (safe === 'USD') return { ...USD_CURRENCY }

  const rates = yield* FxRates
  const cached = yield* rates.getCurrencyRate(safe)
  const now = options.now ? yield* Effect.sync(options.now) : yield* Clock.currentTimeMillis
  if (cached && !isRateStale(cached.updatedAt, now)) return activeFromCachedRate(safe, cached)
  const fallback = (): ActiveCurrency => activeFromCachedRate(safe, cached)

  return yield* Effect.gen(function* () {
    // Retried because a single blip would keep a stale rate for the full `FX_CACHE_TTL_MS`.
    const response = yield* fetchJsonWithRetry(`${FRANKFURTER_URL}${safe}`, {}, options.timeoutMs)
    if (!response.ok) return fallback()
    const responseData = yield* Effect.result(decodeFrankfurterResponse(response.body))
    if (responseData._tag === 'Failure') return fallback()
    const decodedRate = yield* Effect.result(decodeFxRate(responseData.success.rates[safe]))
    if (decodedRate._tag === 'Failure') return fallback()
    const rate = decodedRate.success
    yield* rates.setCurrencyRate({
      code: safe,
      symbol: resolveSymbol(safe),
      rate,
      updatedAt: new Date(now).toISOString(),
    })
    const latest = yield* rates.getCurrencyRate(safe)
    return activeFromCachedRate(safe, latest)
  }).pipe(Effect.catchTag('HttpFetchError', () => Effect.succeed(fallback())))
})
