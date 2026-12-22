import * as Context from 'effect/Context'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import * as HttpClient from 'effect/http/HttpClient'
import * as HttpClientError from 'effect/http/HttpClientError'
import * as HttpClientRequest from 'effect/http/HttpClientRequest'
import * as Layer from 'effect/Layer'
import * as Metric from 'effect/Metric'
import * as Option from 'effect/Option'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'

import { FETCH_TIMEOUT_COUNTER, type OperationalLogCounter } from '../logging/operational-log.js'

// Without a ceiling, a half-open network (for example after wake from sleep) hangs callers indefinitely.
export const DEFAULT_FETCH_TIMEOUT_MS = 8000

/** HTTP statuses are not failures: callers check `response.ok`. */
export class HttpFetchError extends Schema.TaggedError<HttpFetchError>()('HttpFetchError', {
  reason: Schema.Literals(['timeout', 'abort', 'network', 'decode']),
  message: Schema.String,
  url: Schema.String,
}) {}

export const TRANSIENT_RETRY_BASE_MS = 250
export const TRANSIENT_RETRY_CAP_MS = 1_000
export const TRANSIENT_RETRY_RETRIES = 2

const responseJsonSchema = Schema.fromJsonString(Schema.Unknown)
const decodeResponseJson = Schema.decodeUnknownEffect(responseJsonSchema)

/** `Schedule.jittered` can stretch each delay by up to 20%. */
const JITTER_CEILING = 1.2

/**
 * Two retries, because without them one blip keeps a stale FX rate for its 24-hour TTL. Jittered so call sites
 * failing on the same wake-from-sleep do not retry in lockstep.
 */
const transientRetryBaseSchedule: Schedule.Schedule<Duration.Duration, HttpFetchError> = Schedule.min([
  Schedule.exponential(Duration.millis(TRANSIENT_RETRY_BASE_MS)),
  Schedule.spaced(Duration.millis(TRANSIENT_RETRY_CAP_MS)),
]).pipe(Schedule.upTo({ times: TRANSIENT_RETRY_RETRIES }))

export const transientRetrySchedule: Schedule.Schedule<Duration.Duration, HttpFetchError> =
  transientRetryBaseSchedule.pipe(Schedule.jittered)

/** Retrying an `abort` would restart work the caller just cancelled. */
export function isTransientFetchError(error: HttpFetchError): boolean {
  return error.reason === 'timeout' || error.reason === 'network'
}

/** Apply before mapping the error: the guard needs the original `reason`. */
export function retryTransientFetch<A, R>(
  effect: Effect.Effect<A, HttpFetchError, R>,
): Effect.Effect<A, HttpFetchError, R> {
  return effect.pipe(Effect.retry({ schedule: transientRetrySchedule, while: isTransientFetchError }))
}

/**
 * Upper bound of virtual time the retry can take, for tests: a clock advanced too little looks like a hang.
 * Steps the real schedule instead of a formula, so the delay cap and retry count are honoured.
 */
export const worstCaseRetryWindowMs = Effect.fnUntraced(function* (
  perAttemptTimeoutMs: number,
): Effect.fn.Return<number> {
  const step = yield* Schedule.toStep(transientRetryBaseSchedule)
  // The schedule ignores its input, so any error advances it the same way.
  const probe = new HttpFetchError({ reason: 'network', message: 'worst-case window probe', url: 'https://x.test' })
  let scheduleMs = 0
  for (let i = 0; i < TRANSIENT_RETRY_RETRIES; i++) {
    // The schedule cannot complete inside this loop; if it did, fail instead of returning a short window.
    const duration: Duration.Duration = (yield* Effect.orDie(step(0, probe)))[1]
    scheduleMs += Duration.toMillis(duration) * JITTER_CEILING
  }
  return (TRANSIENT_RETRY_RETRIES + 1) * perAttemptTimeoutMs + scheduleMs
})

export interface HttpFetchCounters {
  incrementCounter: (
    name: OperationalLogCounter,
    amount?: number,
    fields?: Record<string, unknown>,
  ) => Effect.Effect<void>
}

const liveFetchCounters: HttpFetchCounters = {
  incrementCounter: Effect.fnUntraced(function* (
    name: OperationalLogCounter,
    amount = 1,
    fields: Record<string, unknown> = {},
  ) {
    yield* Metric.update(Metric.counter(name), amount)
    yield* Effect.logInfo(name).pipe(Effect.annotateLogs({ event: name, context: 'main', ...fields, count: amount }))
  }),
}

function fileFetchTimeout(
  counters: HttpFetchCounters,
  timeoutMs: number,
  url: string,
): Effect.Effect<never, HttpFetchError> {
  return Effect.gen(function* () {
    yield* counters
      .incrementCounter(FETCH_TIMEOUT_COUNTER, 1, { reason: 'timeout' })
      .pipe(Effect.catchCause(() => Effect.void))
    return yield* new HttpFetchError({
      reason: 'timeout',
      message: 'fetch timed out after ' + timeoutMs + 'ms',
      url,
    })
  })
}

export interface HttpFetchResponse {
  readonly ok: boolean
  readonly status: number
  readonly json: Effect.Effect<unknown, HttpFetchError>
}

export interface HttpFetchOptions {
  readonly headers?: HttpClientRequest.Options['headers']
}

function isAbortError(cause: unknown): boolean {
  return (cause instanceof DOMException || cause instanceof Error) && cause.name === 'AbortError'
}

function toHttpFetchError(url: string, error: HttpClientError.HttpClientError): HttpFetchError {
  const cause = error.reason.cause
  return new HttpFetchError({
    reason: isAbortError(cause) ? 'abort' : 'network',
    message: cause instanceof Error ? cause.message : error.message,
    url,
  })
}

function makeHttpFetchLayer(counters: HttpFetchCounters = liveFetchCounters) {
  return Layer.effect(
    HttpFetch,
    Effect.map(HttpClient.HttpClient, client =>
      HttpFetch.of({
        fetch: Effect.fn('HttpFetch.fetch')(function* (
          url: string,
          options: HttpFetchOptions = {},
          timeoutMs: number = DEFAULT_FETCH_TIMEOUT_MS,
        ): Effect.fn.Return<HttpFetchResponse, HttpFetchError> {
          const request = HttpClientRequest.get(url, {
            headers: options.headers,
          })
          const requestEffect = client.execute(request).pipe(
            Effect.mapError(error => toHttpFetchError(url, error)),
            Effect.timeoutOption(Duration.millis(timeoutMs)),
          )
          const outcome = yield* requestEffect
          if (Option.isNone(outcome)) return yield* fileFetchTimeout(counters, timeoutMs, url)

          const response = outcome.value
          return {
            status: response.status,
            ok: response.status >= 200 && response.status < 300,
            json: response.text.pipe(
              Effect.mapError(error => toHttpFetchError(url, error)),
              Effect.flatMap(text =>
                text === ''
                  ? Effect.succeed(null)
                  : decodeResponseJson(text).pipe(
                      Effect.mapError(cause => new HttpFetchError({ reason: 'decode', message: cause.message, url })),
                    ),
              ),
            ),
          }
        }),
      }),
    ),
  )
}

/** The timeout covers the response headers only; use `fetchJsonWithRetry` to retry the body too. */
export class HttpFetch extends Context.Service<
  HttpFetch,
  {
    readonly fetch: (
      url: string,
      options?: HttpFetchOptions,
      timeoutMs?: number,
    ) => Effect.Effect<HttpFetchResponse, HttpFetchError>
  }
>()('watchtower/pipeline/HttpFetch') {
  static get layer() {
    return makeHttpFetchLayer()
  }

  static get layerWithFetch() {
    return (fetchImpl: typeof fetch, counters: HttpFetchCounters = liveFetchCounters) =>
      makeHttpFetchLayer(counters).pipe(
        Layer.provide(FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchImpl)))),
      )
  }
}

export interface HttpJsonResponse {
  readonly ok: boolean
  readonly status: number
  readonly body: unknown
}

/** A non-2xx body is never read. */
export const fetchJsonWithRetry = Effect.fnUntraced(function* (
  url: string,
  options: HttpFetchOptions = {},
  timeoutMs?: number,
): Effect.fn.Return<HttpJsonResponse, HttpFetchError, HttpFetch> {
  const http = yield* HttpFetch
  return yield* Effect.gen(function* () {
    const response = yield* http.fetch(url, options, timeoutMs)
    const body = response.ok ? yield* response.json : undefined
    return { ok: response.ok, status: response.status, body }
  }).pipe(retryTransientFetch)
})
