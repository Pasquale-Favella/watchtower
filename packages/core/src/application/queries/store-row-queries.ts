import { type ProjectRow, projectRowSchema, type SessionRow, sessionRowSchema } from '@watchtower/shared/schemas/views'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type { SqlError } from 'effect/sql/SqlError'

import {
  buildProjectRowsFromSessionData,
  querySessionRowsFromSessionData,
} from '../../analytics/projections/store-rows-calculation.js'
import type { PricingCatalogue } from '../../domain/pricing/pricing-calculation.js'
import { LedgerSessionReads } from '../../ports/ledger-session-reads.js'
import { PricingDiagnostics } from '../../ports/pricing-diagnostics.js'

const decodeSessionRowList = Schema.decodeUnknownEffect(Schema.mutable(Schema.Array(sessionRowSchema)))

const decodeProjectRowList = Schema.decodeUnknownEffect(Schema.mutable(Schema.Array(projectRowSchema)))

export const queryProjectRows = Effect.fn('queryProjectRows')(function* (input: {
  readonly catalogue: PricingCatalogue
}): Effect.fn.Return<ProjectRow[], SqlError | Schema.SchemaError, LedgerSessionReads | PricingDiagnostics> {
  const reads = yield* LedgerSessionReads
  const data = yield* reads.getSessionSummaryData()
  const result = buildProjectRowsFromSessionData(data, input.catalogue)
  const diagnostics = yield* PricingDiagnostics
  yield* diagnostics.reportUnpricedModels(result.unpricedModels)
  return yield* decodeProjectRowList(result.rows)
})

export const querySessionRows = Effect.fn('querySessionRows')(function* (input: {
  readonly catalogue: PricingCatalogue
  readonly filter: { project?: string; since?: string; until?: string }
}): Effect.fn.Return<SessionRow[], SqlError | Schema.SchemaError, LedgerSessionReads | PricingDiagnostics> {
  const reads = yield* LedgerSessionReads
  const data = yield* reads.getSessionSummaryData()
  const result = querySessionRowsFromSessionData(data, input.catalogue, input.filter)
  const diagnostics = yield* PricingDiagnostics
  yield* diagnostics.reportUnpricedModels(result.unpricedModels)
  return yield* decodeSessionRowList(result.rows)
})
