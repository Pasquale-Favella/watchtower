import { type SessionDetail, sessionDetailRequestSchema, sessionDetailSchema } from '@watchtower/shared/schemas/views'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type { SqlError } from 'effect/sql/SqlError'

import { buildSessionSummariesFromSnapshotResult } from '../../analytics/projections/aggregate-calculation.js'
import { calculateSessionDetail } from '../../analytics/projections/session-detail-calculation.js'
import type { PricingCatalogue } from '../../domain/pricing/pricing-calculation.js'
import type { ProxyPathConfig } from '../../domain/sessions/proxy-paths.js'
import { LedgerSessionReads } from '../../ports/ledger-session-reads.js'
import { PricingDiagnostics } from '../../ports/pricing-diagnostics.js'
import { makeLedgerQuerySnapshot } from './ledger-query-snapshot.js'

const decodeSessionDetail = Schema.decodeUnknownEffect(sessionDetailSchema)

const decodeSessionDetailRequest = Schema.decodeUnknownEffect(sessionDetailRequestSchema)

/** Fetch full detail facts for the requested public ID, retaining source identity. */
export const querySessionDetail = Effect.fn('querySessionDetail')(function* (input: {
  readonly catalogue: PricingCatalogue
  readonly proxyPaths: ProxyPathConfig
  readonly sessionId: string
  readonly sourceId?: number
}): Effect.fn.Return<SessionDetail | null, SqlError | Schema.SchemaError, LedgerSessionReads | PricingDiagnostics> {
  const request = yield* decodeSessionDetailRequest(input)
  const reads = yield* LedgerSessionReads
  const data = yield* request.sourceId === undefined
    ? reads.getSessionDetailData(request.sessionId)
    : reads.getSessionDetailData(request.sessionId, request.sourceId)
  const snapshot = makeLedgerQuerySnapshot({ ...data, catalogue: input.catalogue, proxyPaths: input.proxyPaths })
  const result = buildSessionSummariesFromSnapshotResult(snapshot, {
    range: { start: new Date(-8640000000000000), end: new Date(8640000000000000) },
  })
  const diagnostics = yield* PricingDiagnostics
  yield* diagnostics.reportUnpricedModels(result.unpricedModels)
  const session = result.summaries.find(
    summary =>
      summary.sessionId === request.sessionId &&
      (request.sourceId === undefined || summary.sourceId === request.sourceId),
  )
  if (!session) return null
  return yield* decodeSessionDetail(calculateSessionDetail(session))
})
