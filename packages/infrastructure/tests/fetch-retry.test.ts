import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import { it as effectIt } from '@effect/vitest'
import type { DateRange } from '@watchtower/core/domain/observations/types'
import type { CurrencyRate } from '@watchtower/shared/schemas/ledger'
/**
 * An `abort` must never retry: those cases complete under `TestClock` without an `adjust`, because a scheduled
 * retry would park the fiber forever.
 */
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Random from 'effect/Random'
import * as Schedule from 'effect/Schedule'
import type { SchemaError } from 'effect/Schema'
import type { SqlError } from 'effect/sql/SqlError'
import * as TestClock from 'effect/testing/TestClock'
import { afterEach, describe, expect, it } from 'vitest'

import {
  fetchJsonWithRetry,
  HttpFetch,
  HttpFetchError,
  isTransientFetchError,
  TRANSIENT_RETRY_RETRIES,
  transientRetrySchedule,
  worstCaseRetryWindowMs,
} from '../src/ingestion/fetch-utils.js'
import { takeQueuedLogRecords } from '../src/ingestion/file-errors.js'
import { type ActiveCurrency, FX_CACHE_TTL_MS, FxRates, refreshFxRateWithRates } from '../src/pricing/fx.js'
import { PricingRefreshError, refreshPricingNowEffect } from '../src/pricing/models.js'
import { fetchVercelGatewayReportEffect, type ReportRow } from '../src/provider-adapters/vercel-gateway.js'
import { appConfigWithGatewayKey, appConfigWithValues } from './support/app-config.js'

const RANGE: DateRange = {
  start: new Date('2026-01-01T00:00:00.000Z'),
  end: new Date('2026-01-31T00:00:00.000Z'),
}

/** Covers 750 ms of backoff plus the ±20% jitter, which is random, so the exact instant is not fixed. */
const RETRY_ENVELOPE_MS = 5_000

afterEach(() => {
  takeQueuedLogRecords()
})

/**
 * `TestClock` parks a fiber on its first retry delay forever, so too small a window ends in a test timeout instead
 * of a failure. The caller provides `TestClock.layer()` around both the program and this `adjust`: they must share
 * one clock.
 */
function joinAfterAdvance<A, E, R>(program: Effect.Effect<A, E, R>, windowMs: number): Effect.Effect<A, E, R> {
  return Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(program)
    yield* TestClock.adjust(windowMs)
    return yield* Fiber.join(fiber)
  })
}

function failingFetch(reason: 'network' | 'abort', message = 'offline'): { fetch: typeof fetch; calls: () => number } {
  let calls = 0
  const impl = (async () => {
    calls += 1
    throw reason === 'abort' ? new DOMException('aborted', 'AbortError') : new Error(message)
  }) as unknown as typeof fetch
  return { fetch: impl, calls: () => calls }
}

function jsonFetch(status: number, body: unknown): { fetch: typeof fetch; calls: () => number } {
  let calls = 0
  const impl = (async () => {
    calls += 1
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return { fetch: impl, calls: () => calls }
}

function interruptedBodyFetch(reason: 'network' | 'abort'): { fetch: typeof fetch; calls: () => number } {
  let calls = 0
  return {
    calls: () => calls,
    fetch: (async () => {
      calls += 1
      return new Response(
        new ReadableStream<Uint8Array>(
          {
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"partial":'))
            },
            pull(controller) {
              controller.error(reason === 'abort' ? new DOMException('aborted', 'AbortError') : new Error('body reset'))
            },
          },
          { highWaterMark: 0 },
        ),
        { status: 200 },
      )
    }) as typeof fetch,
  }
}

/** Only the per-attempt Clock timeout ends it, like a half-open network. */
function hangingFetch(): { fetch: typeof fetch; calls: () => number } {
  let calls = 0
  const impl = (() => {
    calls += 1
    return new Promise<Response>(() => {})
  }) as typeof fetch
  return { fetch: impl, calls: () => calls }
}

function fakeRates(seed?: CurrencyRate): { saved: Map<string, CurrencyRate>; layer: Layer.Layer<FxRates> } {
  const saved = new Map<string, CurrencyRate>()
  if (seed) saved.set(seed.code, seed)
  return {
    saved,
    layer: FxRates.layerWithRates({
      getCurrencyRate: code => Effect.succeed(saved.get(code) ?? null),
      setCurrencyRate: rate =>
        Effect.sync(() => {
          saved.set(rate.code, rate)
        }),
      getDisplayCurrency: () => Effect.succeed('EUR'),
      setDisplayCurrency: () => Effect.void,
    }),
  }
}

function fxProgram(
  ratesLayer: Layer.Layer<FxRates>,
  fetchImpl: typeof fetch,
): Effect.Effect<ActiveCurrency, SqlError | SchemaError, never> {
  return refreshFxRateWithRates('EUR').pipe(
    Effect.provide(ratesLayer),
    Effect.provide(HttpFetch.layerWithFetch(fetchImpl)),
  )
}

describe('transientRetrySchedule (the shared bounded policy)', () => {
  it('retries exactly twice — three executions in total, then the last failure propagates', async () => {
    let attempts = 0
    const error = await Effect.runPromise(
      joinAfterAdvance(
        Effect.suspend((): Effect.Effect<never, HttpFetchError> => {
          attempts += 1
          return Effect.fail(new HttpFetchError({ reason: 'network', message: 'offline', url: 'https://x.test' }))
        }).pipe(Effect.retry({ schedule: transientRetrySchedule, while: isTransientFetchError }), Effect.flip),
        RETRY_ENVELOPE_MS,
      ).pipe(Effect.provide(TestClock.layer())),
    )
    expect(attempts).toBe(1 + TRANSIENT_RETRY_RETRIES)
    expect(error).toBeInstanceOf(HttpFetchError)
  })

  it('each delay is 250ms then 500ms scaled by jittered (±20%), so the whole envelope is sub-second', async () => {
    const bounds = await Effect.runPromise(
      Effect.gen(function* () {
        const step = yield* Schedule.toStep(transientRetrySchedule)
        const error = new HttpFetchError({ reason: 'network', message: 'x', url: 'https://x.test' })
        // 250 ms and 500 ms, each scaled by [0.8, 1.2].
        const first = yield* step(0, error)
        const second = yield* step(0, error)
        return { first: Duration.toMillis(first[0]), second: Duration.toMillis(second[0]) }
      }),
    )
    expect(bounds.first).toBeGreaterThanOrEqual(200)
    expect(bounds.first).toBeLessThanOrEqual(300)
    expect(bounds.second).toBeGreaterThanOrEqual(400)
    expect(bounds.second).toBeLessThanOrEqual(600)
  })

  it('derives the retry window from nominal delays, so low jitter samples cannot undercount it', async () => {
    for (const [sample, expectedDelays] of [
      [0, [200, 400]],
      [1, [300, 600]],
    ] as const) {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const step = yield* Schedule.toStep(transientRetrySchedule)
          const error = new HttpFetchError({ reason: 'network', message: 'x', url: 'https://x.test' })
          const first = yield* step(0, error)
          const second = yield* step(0, error)
          return {
            sampledDelays: [Duration.toMillis(first[1]), Duration.toMillis(second[1])],
            window: yield* worstCaseRetryWindowMs(100),
          }
        }).pipe(
          Effect.provideService(Random.Random, {
            nextIntUnsafe: () => 0,
            nextDoubleUnsafe: () => sample,
          }),
        ),
      )

      expect(result.sampledDelays).toEqual(expectedDelays)
      expect(result.window).toBe(1_200)
      expect(result.window).toBeGreaterThanOrEqual(300 + result.sampledDelays[0] + result.sampledDelays[1])
    }
  })

  it('isTransientFetchError retries timeout and network, never abort', () => {
    const at = (reason: 'timeout' | 'abort' | 'network'): boolean =>
      isTransientFetchError(new HttpFetchError({ reason, message: 'x', url: 'u' }))
    expect(at('timeout')).toBe(true)
    expect(at('network')).toBe(true)
    expect(at('abort')).toBe(false)
  })
})

describe('HttpFetch stays single-attempt (the retry is a call-site property)', () => {
  it('one raw fetch on a network rejection — no retry inside the service', async () => {
    const { fetch, calls } = failingFetch('network')
    const error = await Effect.runPromise(
      Effect.gen(function* () {
        const http = yield* HttpFetch
        return yield* http.fetch('https://example.test/x')
      }).pipe(Effect.provide(HttpFetch.layerWithFetch(fetch)), Effect.flip),
    )
    expect(error).toBeInstanceOf(HttpFetchError)
    expect(calls()).toBe(1)
  })
})

describe('response body transport participates in the shared retry policy', () => {
  effectIt.effect('FX retries a partial body failure before falling back', () =>
    Effect.gen(function* () {
      const down = interruptedBodyFetch('network')
      const { layer, saved } = fakeRates()
      const result = yield* joinAfterAdvance(fxProgram(layer, down.fetch), RETRY_ENVELOPE_MS)
      expect(down.calls()).toBe(1 + TRANSIENT_RETRY_RETRIES)
      expect(result.rate).toBe(1)
      expect(saved.size).toBe(0)
    }),
  )

  effectIt.effect('pricing retries a partial body failure before returning a typed fetch error', () =>
    Effect.gen(function* () {
      const down = interruptedBodyFetch('network')
      const error = yield* joinAfterAdvance(
        refreshPricingNowEffect().pipe(
          Effect.provide(NodeFileSystem.layer),
          Effect.provide(HttpFetch.layerWithFetch(down.fetch)),
          Effect.provide(appConfigWithValues({ vercelGatewayApiKey: null, pricingCacheTtlMs: Infinity })),
          Effect.flip,
        ),
        RETRY_ENVELOPE_MS,
      )
      expect(down.calls()).toBe(1 + TRANSIENT_RETRY_RETRIES)
      expect(error).toBeInstanceOf(PricingRefreshError)
      expect(error.reason).toBe('fetch')
    }),
  )

  effectIt.effect('gateway retries a partial body failure and logs one fallback', () =>
    Effect.gen(function* () {
      const down = interruptedBodyFetch('network')
      const rows = yield* joinAfterAdvance(
        fetchVercelGatewayReportEffect(RANGE).pipe(
          Effect.provide(HttpFetch.layerWithFetch(down.fetch)),
          Effect.provide(appConfigWithGatewayKey('test-key')),
        ),
        RETRY_ENVELOPE_MS,
      )
      expect(down.calls()).toBe(1 + TRANSIENT_RETRY_RETRIES)
      expect(rows).toEqual([])
      expect(takeQueuedLogRecords()).toHaveLength(1)
    }),
  )

  effectIt.effect('a body abort does not schedule another request', () =>
    Effect.gen(function* () {
      const down = interruptedBodyFetch('abort')
      const error = yield* fetchJsonWithRetry('https://example.test/body').pipe(
        Effect.provide(HttpFetch.layerWithFetch(down.fetch)),
        Effect.flip,
      )
      expect(error.reason).toBe('abort')
      expect(down.calls()).toBe(1)
    }),
  )

  effectIt.effect('malformed JSON does not schedule another request', () =>
    Effect.gen(function* () {
      let calls = 0
      const fetchImpl = (async () => {
        calls += 1
        return new Response('{"unfinished":', { status: 200 })
      }) as typeof fetch
      const error = yield* fetchJsonWithRetry('https://example.test/body').pipe(
        Effect.provide(HttpFetch.layerWithFetch(fetchImpl)),
        Effect.flip,
      )
      expect(error.reason).toBe('decode')
      expect(calls).toBe(1)
    }),
  )

  effectIt.effect('non-2xx responses neither read a body nor schedule another request', () =>
    Effect.gen(function* () {
      let calls = 0
      let reads = 0
      const fetchImpl = (async () => {
        calls += 1
        return new Response(
          new ReadableStream(
            {
              pull: () => {
                reads += 1
              },
            },
            { highWaterMark: 0 },
          ),
          { status: 503 },
        )
      }) as typeof fetch
      const result = yield* fetchJsonWithRetry('https://example.test/body').pipe(
        Effect.provide(HttpFetch.layerWithFetch(fetchImpl)),
      )
      expect(result.status).toBe(503)
      expect(result.ok).toBe(false)
      expect(calls).toBe(1)
      expect(reads).toBe(0)
    }),
  )
})

describe('refreshFxRateWithRates + transient retry', () => {
  it('a network failure retries twice, then degrades to the last cached rate with the SAME updatedAt', async () => {
    const seeded = await Effect.runPromise(
      Effect.gen(function* () {
        const { saved, layer } = fakeRates()
        const good = jsonFetch(200, { rates: { EUR: 0.9 } })
        const first = yield* fxProgram(layer, good.fetch)
        expect(good.calls()).toBe(1)
        expect(first.rate).toBe(0.9)
        const pinnedUpdatedAt = saved.get('EUR')?.updatedAt
        expect(pinnedUpdatedAt).toBe(first.updatedAt)

        yield* TestClock.adjust(FX_CACHE_TTL_MS + 1)

        const down = failingFetch('network')
        const fallback = yield* joinAfterAdvance(fxProgram(layer, down.fetch), RETRY_ENVELOPE_MS)
        return { calls: down.calls(), fallback, pinnedUpdatedAt, stillCached: saved.get('EUR') }
      }).pipe(Effect.provide(TestClock.layer())),
    )
    expect(seeded.calls).toBe(1 + TRANSIENT_RETRY_RETRIES)
    expect(seeded.fallback).toMatchObject({ code: 'EUR', rate: 0.9, updatedAt: seeded.pinnedUpdatedAt })
    // The failed refresh persisted nothing, so the cached rate keeps its age.
    expect(seeded.stillCached).toMatchObject({ rate: 0.9, updatedAt: seeded.pinnedUpdatedAt })
  })

  it('a network failure retries twice with nothing cached, then falls back to USD rate 1', async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { layer } = fakeRates()
        const down = failingFetch('network')
        const active = yield* joinAfterAdvance(fxProgram(layer, down.fetch), RETRY_ENVELOPE_MS)
        return { calls: down.calls(), active }
      }).pipe(Effect.provide(TestClock.layer())),
    )
    expect(result.calls).toBe(1 + TRANSIENT_RETRY_RETRIES)
    expect(result.active.rate).toBe(1)
  })

  it('recovers inside the retry window: attempt 3 succeeds and persists the fresh rate', async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { saved, layer } = fakeRates()
        let calls = 0
        const flaky = (async () => {
          calls += 1
          if (calls < 3) throw new Error('blip')
          return new Response(JSON.stringify({ rates: { EUR: 0.85 } }), { status: 200 })
        }) as unknown as typeof fetch
        const active = yield* joinAfterAdvance(fxProgram(layer, flaky), RETRY_ENVELOPE_MS)
        return { calls, active, saved: saved.get('EUR') }
      }).pipe(Effect.provide(TestClock.layer())),
    )
    expect(result.calls).toBe(3)
    expect(result.active.rate).toBe(0.85)
    expect(result.saved).toMatchObject({ rate: 0.85 })
  })

  it('an abort retries ZERO times: one fetch, and the program finishes with no clock advance at all', async () => {
    const { saved, layer } = fakeRates()
    const down = failingFetch('abort')
    // No `TestClock.adjust`: if the retry policy ran, this would never resolve.
    const active = await Effect.runPromise(fxProgram(layer, down.fetch).pipe(Effect.provide(TestClock.layer())))
    expect(down.calls()).toBe(1)
    expect(active.rate).toBe(1)
    expect(saved.get('EUR')).toBeUndefined()
  })
})

describe('refreshPricingNowEffect + transient retry', () => {
  it('a network failure retries twice, then raises the same typed fetch error', async () => {
    const down = failingFetch('network')
    const result = await Effect.runPromise(
      joinAfterAdvance(
        refreshPricingNowEffect()
          .pipe(Effect.provide(NodeFileSystem.layer))
          .pipe(
            Effect.provide(HttpFetch.layerWithFetch(down.fetch)),
            Effect.provide(appConfigWithValues({ vercelGatewayApiKey: null, pricingCacheTtlMs: Infinity })),
            Effect.flip,
          ),
        RETRY_ENVELOPE_MS,
      ).pipe(Effect.provide(TestClock.layer())),
    )
    expect(down.calls()).toBe(1 + TRANSIENT_RETRY_RETRIES)
    expect(result).toBeInstanceOf(PricingRefreshError)
    expect(result.reason).toBe('fetch')
  })

  it('an abort retries ZERO times and propagates on the first attempt', async () => {
    const down = failingFetch('abort')
    const error = await Effect.runPromise(
      refreshPricingNowEffect()
        .pipe(Effect.provide(NodeFileSystem.layer))
        .pipe(
          Effect.provide(HttpFetch.layerWithFetch(down.fetch)),
          Effect.provide(appConfigWithValues({ vercelGatewayApiKey: null, pricingCacheTtlMs: Infinity })),
          Effect.flip,
        ),
    )
    expect(down.calls()).toBe(1)
    expect(error).toBeInstanceOf(PricingRefreshError)
    expect(error.reason).toBe('fetch')
  })

  it('a non-2xx status is still NOT a failure: one fetch, typed http error, no retry', async () => {
    const bad = jsonFetch(503, {})
    const error = await Effect.runPromise(
      refreshPricingNowEffect()
        .pipe(Effect.provide(NodeFileSystem.layer))
        .pipe(
          Effect.provide(HttpFetch.layerWithFetch(bad.fetch)),
          Effect.provide(appConfigWithValues({ vercelGatewayApiKey: null, pricingCacheTtlMs: Infinity })),
          Effect.flip,
        ),
    )
    expect(bad.calls()).toBe(1)
    expect(error).toBeInstanceOf(PricingRefreshError)
    expect(error.reason).toBe('http')
  })
})

describe('fetchVercelGatewayReportEffect + transient retry', () => {
  it('a network failure retries twice, then returns [] with ONE `unreachable` warn', async () => {
    const down = failingFetch('network')
    const rows = await Effect.runPromise(
      joinAfterAdvance(
        fetchVercelGatewayReportEffect(RANGE).pipe(
          Effect.provide(HttpFetch.layerWithFetch(down.fetch)),
          Effect.provide(appConfigWithGatewayKey('test-key')),
        ),
        RETRY_ENVELOPE_MS,
      ).pipe(Effect.provide(TestClock.layer())),
    )
    expect(down.calls()).toBe(1 + TRANSIENT_RETRY_RETRIES)
    expect(rows).toEqual([])
    // The retries must stay invisible in the log.
    expect(takeQueuedLogRecords().map(record => record.fields.code)).toEqual(['unreachable'])
  })

  it('an abort retries ZERO times and still answers [] with one `abort` warn', async () => {
    const down = failingFetch('abort')
    const rows = await Effect.runPromise(
      fetchVercelGatewayReportEffect(RANGE).pipe(
        Effect.provide(HttpFetch.layerWithFetch(down.fetch)),
        Effect.provide(appConfigWithGatewayKey('test-key')),
      ),
    )
    expect(down.calls()).toBe(1)
    expect(rows).toEqual([])
    expect(takeQueuedLogRecords().map(record => record.fields.code)).toEqual(['abort'])
  })

  it('a non-2xx status is still NOT a failure: one fetch, one `http-<status>` warn, no retry', async () => {
    const bad = jsonFetch(500, {})
    const rows: ReportRow[] = await Effect.runPromise(
      fetchVercelGatewayReportEffect(RANGE).pipe(
        Effect.provide(HttpFetch.layerWithFetch(bad.fetch)),
        Effect.provide(appConfigWithGatewayKey('test-key')),
      ),
    )
    expect(bad.calls()).toBe(1)
    expect(rows).toEqual([])
    expect(takeQueuedLogRecords().map(record => record.fields.code)).toEqual(['http-500'])
  })

  it('recovers inside the retry window: attempt 3 succeeds and the rows come back', async () => {
    let calls = 0
    const flaky = (async () => {
      calls += 1
      if (calls < 3) throw new Error('blip')
      return new Response(JSON.stringify({ results: [{ day: '2026-01-05', total_cost: 1.5 }] }), { status: 200 })
    }) as unknown as typeof fetch
    const rows = await Effect.runPromise(
      joinAfterAdvance(
        fetchVercelGatewayReportEffect(RANGE).pipe(
          Effect.provide(HttpFetch.layerWithFetch(flaky)),
          Effect.provide(appConfigWithGatewayKey('test-key')),
        ),
        RETRY_ENVELOPE_MS,
      ).pipe(Effect.provide(TestClock.layer())),
    )
    expect(calls).toBe(3)
    expect(rows).toEqual([{ day: '2026-01-05', total_cost: 1.5 }])
    expect(takeQueuedLogRecords()).toEqual([])
  })
})

describe('the timeout reason is retried, then degrades exactly as it did before', () => {
  it('FX: a hung fetch times out three times, then falls back to rate 1 without persisting', async () => {
    const { saved, layer } = fakeRates()
    const hang = hangingFetch()
    const active = await Effect.runPromise(
      joinAfterAdvance(
        refreshFxRateWithRates('EUR', { timeoutMs: 100 }).pipe(
          Effect.provide(layer),
          Effect.provide(HttpFetch.layerWithFetch(hang.fetch)),
        ),
        2_000,
      ).pipe(Effect.provide(TestClock.layer())),
    )
    expect(hang.calls()).toBe(1 + TRANSIENT_RETRY_RETRIES)
    expect(active.rate).toBe(1)
    expect(saved.get('EUR')).toBeUndefined()
  })

  it('pricing: a hung fetch times out three times, then raises the typed fetch error', async () => {
    const hang = hangingFetch()
    const error = await Effect.runPromise(
      joinAfterAdvance(
        refreshPricingNowEffect({ timeoutMs: 100 })
          .pipe(Effect.provide(NodeFileSystem.layer))
          .pipe(
            Effect.provide(HttpFetch.layerWithFetch(hang.fetch)),
            Effect.provide(appConfigWithValues({ vercelGatewayApiKey: null, pricingCacheTtlMs: Infinity })),
            Effect.flip,
          ),
        2_000,
      ).pipe(Effect.provide(TestClock.layer())),
    )
    expect(hang.calls()).toBe(1 + TRANSIENT_RETRY_RETRIES)
    expect(error).toBeInstanceOf(PricingRefreshError)
    expect(error.reason).toBe('fetch')
  })

  it('gateway: a hung fetch times out three times, then returns [] with ONE `timeout` warn', async () => {
    const hang = hangingFetch()
    const rows = await Effect.runPromise(
      joinAfterAdvance(
        fetchVercelGatewayReportEffect(RANGE).pipe(
          Effect.provide(HttpFetch.layerWithFetch(hang.fetch)),
          Effect.provide(appConfigWithGatewayKey('test-key')),
        ),
        25_000,
      ).pipe(Effect.provide(TestClock.layer())),
    )
    expect(hang.calls()).toBe(1 + TRANSIENT_RETRY_RETRIES)
    expect(rows).toEqual([])
    expect(takeQueuedLogRecords().map(record => record.fields.code)).toEqual(['timeout'])
  })
})
