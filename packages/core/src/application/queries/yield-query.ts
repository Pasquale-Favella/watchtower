import { type YieldPayload, yieldPayloadSchema } from '@watchtower/shared/schemas/yield'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type { SqlError } from 'effect/sql/SqlError'

import { calculateYieldPayload } from '../../analytics/attribution/yield-calculation.js'
import {
  buildSessionSummariesFromSnapshotResult,
  groupSummariesIntoProjects,
} from '../../analytics/projections/aggregate-calculation.js'
import { overviewQueryRanges, scopeDateRange } from '../../domain/sessions/overview-scope.js'
import { PricingDiagnostics } from '../../ports/pricing-diagnostics.js'
import type { LedgerQueries } from '../../ports/repository.js'
import { inspectYieldProjects, type RepositoryInspection } from '../../ports/repository-inspection.js'
import { loadLedgerQuerySnapshotEffect } from './ledger-query-snapshot.js'
import type { ScopedViewQueryInputs } from './view-queries.js'

const decodeYieldPayload = Schema.decodeUnknownEffect(yieldPayloadSchema)

export const queryYieldView = Effect.fn('queryYieldView')(function* (
  input: ScopedViewQueryInputs,
): Effect.fn.Return<
  YieldPayload,
  SqlError | Schema.SchemaError,
  LedgerQueries | PricingDiagnostics | RepositoryInspection
> {
  const now = DateTime.toDateUtc(yield* DateTime.now)
  const { range, readRange } = overviewQueryRanges(input.scope, now)
  const snapshot = yield* loadLedgerQuerySnapshotEffect(input, readRange)
  const calculation = buildSessionSummariesFromSnapshotResult(snapshot, {
    range,
    provider: input.scope.provider,
  })
  const detectorRange = scopeDateRange(input.scope, now) ?? { start: new Date(0), end: now }
  const evidenceRange = {
    start: detectorRange.start,
    end: new Date(Math.min(detectorRange.end.getTime() + 60 * 60 * 1000, now.getTime())),
    observedAt: now,
  }
  const groups = yield* inspectYieldProjects(groupSummariesIntoProjects(calculation.summaries), evidenceRange)
  const payload = calculateYieldPayload(groups, detectorRange, now, evidenceRange)
  const diagnostics = yield* PricingDiagnostics
  yield* diagnostics.reportUnpricedModels(calculation.unpricedModels)
  return yield* decodeYieldPayload(payload)
})
