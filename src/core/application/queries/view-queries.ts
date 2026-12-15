import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type { SqlError } from 'effect/sql/SqlError'

import {
  calculateAnalyticalViews,
  calculateDashboardViews,
  type ViewCalculationInputs,
} from '@/core/analytics/metrics/view-aggregate-calculation.js'
import { LedgerViewReads } from '@/core/ports/ledger-view-reads.js'
import { PricingDiagnostics } from '@/core/ports/pricing-diagnostics.js'
import type { OverviewScope } from '@/shared/schemas/overview.js'
import {
  type AnalyticalViews,
  analyticalViewsSchema,
  type DashboardViews,
  dashboardViewsSchema,
} from '@/shared/schemas/views.js'

const decodeAnalyticalViews = Schema.decodeUnknownEffect(analyticalViewsSchema)

const decodeDashboardViews = Schema.decodeUnknownEffect(dashboardViewsSchema)

export type ViewQueryInputs = ViewCalculationInputs
export type ScopedViewQueryInputs = ViewQueryInputs & { readonly scope: OverviewScope }

export const queryDashboardViews = Effect.fn('queryDashboardViews')(function* (
  input: ViewQueryInputs,
): Effect.fn.Return<DashboardViews, SqlError | Schema.SchemaError, LedgerViewReads | PricingDiagnostics> {
  const reads = yield* LedgerViewReads
  const data = yield* reads.getViewData()
  const result = calculateDashboardViews(data, input)
  const diagnostics = yield* PricingDiagnostics
  yield* diagnostics.reportUnpricedModels(result.unpricedModels)
  return yield* decodeDashboardViews(result.value)
})

export const queryAnalyticalViews = Effect.fn('queryAnalyticalViews')(function* (
  input: ViewQueryInputs,
): Effect.fn.Return<AnalyticalViews, SqlError | Schema.SchemaError, LedgerViewReads | PricingDiagnostics> {
  const reads = yield* LedgerViewReads
  const data = yield* reads.getViewData()
  const result = calculateAnalyticalViews(data, input)
  const diagnostics = yield* PricingDiagnostics
  yield* diagnostics.reportUnpricedModels(result.unpricedModels)
  return yield* decodeAnalyticalViews(result.value)
})
