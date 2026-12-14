import * as Effect from 'effect/Effect'
import * as Redacted from 'effect/Redacted'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'

import type { DateRange } from '@/core/domain/observations/types.js'
import { type GatewayReportRow, gatewayReportSchema } from '@/core/domain/providers/gateway-report.js'
import { AppConfig } from '@/infrastructure/config/app-config.js'
import { fetchJsonWithRetry, HttpFetch, HttpFetchError } from '@/infrastructure/ingestion/fetch-utils.js'
import { fileErrorCode, queueLogRecord } from '@/infrastructure/ingestion/file-errors.js'
import type {
  ParsedProviderCall,
  Provider,
  ProviderScanContext,
  SessionParser,
  SessionSource,
} from '@/infrastructure/provider-adapters/types.js'

const decodeUnknownEffectGatewayReport = Schema.decodeUnknownEffect(gatewayReportSchema)

const REPORT_URL = 'https://ai-gateway.vercel.sh/v1/report'

export type ReportRow = GatewayReportRow

function formatUtcDate(d: Date): string {
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Legacy failure code for the gateway warn log. The old `fetchWithTimeout`
 * path logged the raw error's name slug (`abort`, `timeout`, else the
 * `unreachable` fallback); `HttpFetchError` carries a `reason` instead, so map
 * it back to preserve the exact codes. */
function gatewayFailureCode(err: unknown): string {
  if (err instanceof HttpFetchError) {
    if (err.reason === 'timeout') return 'timeout'
    if (err.reason === 'abort') return 'abort'
    return 'unreachable'
  }
  return fileErrorCode(err, 'unreachable')
}

function queueGatewayWarn(code: string): void {
  queueLogRecord({
    logEvent: 'scan.file-error',
    level: 'warn',
    fields: { op: 'scan', provider: 'vercel-gateway', code },
  })
}

/** Fiber interruption cancels the request through HttpClient. */
export const fetchVercelGatewayReportEffect = Effect.fn('fetchVercelGatewayReport')(function* (
  dateRange: DateRange,
): Effect.fn.Return<ReportRow[], never, HttpFetch | AppConfig> {
  const { vercelGatewayApiKey: key } = (yield* AppConfig).secrets
  if (!key) return []

  const params = new URLSearchParams({
    start_date: formatUtcDate(dateRange.start),
    end_date: formatUtcDate(dateRange.end),
    date_part: 'day',
    group_by: 'model',
  })

  return yield* Effect.gen(function* () {
    // Bounded transient retry (F15/A1) on request and body transport: discovery used to
    // answer "no sessions" (plus one `unreachable` warn) off a single blip,
    // which silently zeroes a whole provider's cost for the scan. The
    // non-2xx arm below stays OUTSIDE the retry — a 401/500 is a real answer,
    // and the warn code it logs is byte-identical to today's.
    const res = yield* fetchJsonWithRetry(`${REPORT_URL}?${params}`, {
      headers: {
        Authorization: `Bearer ${Redacted.value(key)}`,
        Accept: 'application/json',
      },
    })

    if (!res.ok) {
      // The gateway error body can carry request echoes — status only.
      yield* Effect.sync(() => queueGatewayWarn(`http-${res.status}`))
      return []
    }

    const report = yield* decodeUnknownEffectGatewayReport(res.body)
    return report.results ?? []
  }).pipe(
    Effect.catch(err =>
      Effect.sync(() => {
        queueGatewayWarn(gatewayFailureCode(err))
        return []
      }),
    ),
  )
})

function gatewayCall(row: ReportRow, source: SessionSource, seenKeys: Set<string>): ParsedProviderCall | undefined {
  const day = row.day ?? ''
  const model = row.model ?? 'unknown'
  const costUSD = row.total_cost ?? 0
  const inputTokens = row.input_tokens ?? 0
  const outputTokens = row.output_tokens ?? 0
  if (costUSD === 0 && inputTokens === 0 && outputTokens === 0) return undefined
  const deduplicationKey = `vercel-gateway:${day}:${model}`
  if (seenKeys.has(deduplicationKey)) return undefined
  seenKeys.add(deduplicationKey)
  return {
    provider: 'vercel-gateway',
    model,
    inputTokens,
    outputTokens,
    cacheCreationInputTokens: row.cache_creation_input_tokens ?? 0,
    cacheReadInputTokens: row.cached_input_tokens ?? 0,
    cachedInputTokens: 0,
    reasoningTokens: row.reasoning_tokens ?? 0,
    webSearchRequests: 0,
    costUSD,
    tools: [],
    bashCommands: [],
    timestamp: day ? `${day}T12:00:00.000Z` : '',
    speed: 'standard',
    deduplicationKey,
    userMessage: '',
    sessionId: `${day}:${model}`,
    project: source.project,
  }
}

function createParser(
  source: SessionSource,
  seenKeys: Set<string>,
  dateRange?: DateRange,
  context: ProviderScanContext = {},
): SessionParser {
  const parseWith = (
    fetchReport: ProviderScanContext['fetchGatewayReport'],
  ): Stream.Stream<ParsedProviderCall, Error> =>
    Stream.unwrap(
      Effect.gen(function* () {
        if (!dateRange) return Stream.empty
        if (!fetchReport) return yield* Effect.fail(new Error('Gateway report capability missing'))
        const rows = yield* fetchReport(dateRange)
        return Stream.fromIterable(rows).pipe(
          Stream.rechunk(1),
          Stream.map(row => gatewayCall(row, source, seenKeys)),
          Stream.filter((call): call is ParsedProviderCall => call !== undefined),
        )
      }),
    )
  return { parseStream: () => parseWith(context.fetchGatewayReport) }
}

const discoverGatewayEffect = Effect.fnUntraced(function* (
  context: ProviderScanContext = {},
): Effect.fn.Return<SessionSource[], Error, AppConfig> {
  const enabled = context.gatewayEnabled ?? (yield* AppConfig).secrets.vercelGatewayApiKey !== null
  return enabled ? [{ path: 'vercel-ai-gateway:report', project: 'Vercel AI Gateway', provider: 'vercel-gateway' }] : []
})

export const vercelGateway: Provider = {
  name: 'vercel-gateway',
  displayName: 'Vercel AI Gateway',
  network: true,

  modelDisplayName(model: string): string {
    const slash = model.indexOf('/')
    return slash >= 0 ? model.slice(slash + 1) : model
  },

  toolDisplayName(rawTool: string): string {
    return rawTool
  },

  discoverSessionsEffect: discoverGatewayEffect,

  createSessionParser(
    source: SessionSource,
    seenKeys: Set<string>,
    dateRange?: DateRange,
    context?: ProviderScanContext,
  ): SessionParser {
    return createParser(source, seenKeys, dateRange, context)
  },
}
