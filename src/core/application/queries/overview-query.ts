import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type { SqlError } from 'effect/sql/SqlError'

import { type OverviewPayload, overviewPayloadSchema } from '@/shared/schemas/overview.js'
import { calculateOverviewFromData } from '@/core/analytics/projections/overview-calculation.js'
import { overviewQueryRanges } from '@/core/domain/sessions/overview-scope.js'
import type { LocalModelSavings } from '@/core/domain/pricing/pricing-calculation.js'
import { LedgerViewReads } from '@/core/ports/ledger-view-reads.js'
import { PricingDiagnostics } from '@/core/ports/pricing-diagnostics.js'
import type { ScopedViewQueryInputs } from '@/core/application/queries/view-queries.js'

const decodeUnknownEffectOverviewPayload = Schema.decodeUnknownEffect(overviewPayloadSchema)

export type OverviewQueryInputs = ScopedViewQueryInputs & { readonly localSavings: LocalModelSavings }

export const queryOverview = Effect.fn('queryOverview')(function* (
  input: OverviewQueryInputs,
): Effect.fn.Return<OverviewPayload, SqlError | Schema.SchemaError, LedgerViewReads | PricingDiagnostics> {
  const now = DateTime.toDateUtc(yield* DateTime.now)
  const reads = yield* LedgerViewReads
  const { readRange } = overviewQueryRanges(input.scope, now)
  const data = yield* reads.getOverviewData(readRange)
  const result = calculateOverviewFromData(data, input.scope, now, input.catalogue, input.localSavings)
  const diagnostics = yield* PricingDiagnostics
  yield* diagnostics.reportUnpricedModels(result.unpricedModels)
  return yield* decodeUnknownEffectOverviewPayload(result.value)
})
