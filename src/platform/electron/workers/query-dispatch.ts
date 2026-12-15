import type * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type { SqlError } from 'effect/sql/SqlError'

import { DEFAULT_SKILLS_THRESHOLDS, skillsThresholdsSchema } from '@/shared/schemas/skills.js'
import type { AssistantSetup } from '@/core/ports/assistant-setup.js'
import { queryCompareView } from '@/core/application/queries/compare-query.js'
import type { ExportFiles } from '@/core/ports/export-files.js'
import { queryExport } from '@/core/application/queries/export-query.js'
import { queryLedgerMcpCalls, queryLedgerMcpScope } from '@/core/application/queries/ledger-mcp-query.js'
import { queryModelsView } from '@/core/application/queries/models-query.js'
import { queryOptimizeView } from '@/core/application/queries/optimize-query.js'
import { queryOverview } from '@/core/application/queries/overview-query.js'
import type { PricingDiagnostics } from '@/core/ports/pricing-diagnostics.js'
import { queryPullRequestsView } from '@/core/application/queries/pull-requests-query.js'
import type { RepositoryInspection } from '@/core/ports/repository-inspection.js'
import { querySessionDetail } from '@/core/application/queries/session-detail-query.js'
import { querySessionSearch } from '@/core/application/queries/session-search-query.js'
import { querySessionsView } from '@/core/application/queries/sessions-query.js'
import { querySkillsView } from '@/core/application/queries/skills-query.js'
import { querySpendView } from '@/core/application/queries/spend-query.js'
import { queryProjectRows, querySessionRows } from '@/core/application/queries/store-row-queries.js'
import { queryAnalyticalViews, queryDashboardViews } from '@/core/application/queries/view-queries.js'
import { queryYieldView } from '@/core/application/queries/yield-query.js'
import {
  captureLocalModelSavings,
  captureModelPricingCatalogue,
  captureProxyPaths,
} from '@/infrastructure/pricing/models.js'
import type { LedgerExportReads } from '@/core/ports/ledger-export-reads.js'
import type { LedgerConfig, LedgerQueries } from '@/core/ports/repository.js'
import type { LedgerSessionReads } from '@/core/ports/ledger-session-reads.js'
import type { LedgerViewReads } from '@/core/ports/ledger-view-reads.js'
import type { DbWorkerCall, OperationHandlers } from '@/platform/electron/workers/rpc-operations.js'
import type { WorkerQueryRpcs } from '@/shared/rpc/worker.js'

const decodeSkillsThresholds = Schema.decodeUnknownResult(skillsThresholdsSchema)

type QueryServices =
  | LedgerQueries
  | LedgerConfig
  | LedgerSessionReads
  | LedgerViewReads
  | LedgerExportReads
  | PricingDiagnostics
  | AssistantSetup
  | RepositoryInspection
  | ExportFiles

type QueryHandlers = OperationHandlers<typeof WorkerQueryRpcs, SqlError | Schema.SchemaError, QueryServices>

/** The worker operations answered by an application query. */
export type LedgerQueryTag = keyof QueryHandlers

/** One application query per operation; each reads the pricing catalogue when it runs. */
const queryHandlers: QueryHandlers = {
  'ledger-mcp:scope': ({ scope }) =>
    queryLedgerMcpScope({ scope, catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() }),

  'ledger-mcp:calls': payload =>
    queryLedgerMcpCalls({ ...payload, catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() }),

  'store:views': () =>
    queryDashboardViews({ catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() }),

  'store:projects': () => queryProjectRows({ catalogue: captureModelPricingCatalogue() }),

  'store:sessions': ({ filter }) =>
    querySessionRows({ catalogue: captureModelPricingCatalogue(), filter: filter ?? {} }),

  'sessions:view': ({ scope }) =>
    querySessionsView({ scope, catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() }),

  'pullRequests:view': ({ scope }) =>
    queryPullRequestsView({ scope, catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() }),

  'spend:view': ({ scope }) =>
    querySpendView({ scope, catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() }),

  'models:view': ({ scope }) =>
    queryModelsView({ scope, catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() }),

  'compare:view': ({ scope, pair }) =>
    queryCompareView({ scope, pair, catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() }),

  'optimize:view': ({ scope }) =>
    queryOptimizeView({ scope, catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() }),

  'skills:view': ({ scope, thresholds }) => {
    // Schema decoding requires positive integer thresholds and applies
    // defaults. Invalid IPC values use the default pair (ADR 0005).
    const parsed = decodeSkillsThresholds(thresholds)
    // Dismissals ride every fetch (ticket 25): the not-a-skill store filters
    // rejected patterns out of drafts AND opportunities before the gate.
    return querySkillsView({
      scope,
      thresholds: parsed._tag === 'Success' ? parsed.success : DEFAULT_SKILLS_THRESHOLDS,
      catalogue: captureModelPricingCatalogue(),
      proxyPaths: captureProxyPaths(),
    })
  },

  'optimize:yield': ({ scope }) =>
    queryYieldView({ scope, catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() }),

  'store:session': ({ sessionId, sourceId }) =>
    querySessionDetail({
      sessionId,
      sourceId,
      catalogue: captureModelPricingCatalogue(),
      proxyPaths: captureProxyPaths(),
    }),

  'store:analytics': () =>
    queryAnalyticalViews({ catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() }),

  'overview:query': ({ scope }) =>
    queryOverview({
      scope,
      catalogue: captureModelPricingCatalogue(),
      proxyPaths: captureProxyPaths(),
      localSavings: captureLocalModelSavings(),
    }),

  'store:search': ({ query }) => querySessionSearch({ query, catalogue: captureModelPricingCatalogue() }),

  'export:csv': ({ outputPath }) =>
    queryExport({
      kind: 'csv',
      outputPath,
      catalogue: captureModelPricingCatalogue(),
      proxyPaths: captureProxyPaths(),
    }),

  'export:json': ({ outputPath }) =>
    queryExport({
      kind: 'json',
      outputPath,
      catalogue: captureModelPricingCatalogue(),
      proxyPaths: captureProxyPaths(),
    }),
}

export function isLedgerQueryCall(call: DbWorkerCall): call is DbWorkerCall<LedgerQueryTag> {
  return Object.hasOwn(queryHandlers, call.tag)
}

/** The transport chose a query; the application Effect runs in the worker's existing runtime. */
export function ledgerQueryRequest(
  call: DbWorkerCall<LedgerQueryTag>,
): Effect.Effect<unknown, SqlError | Schema.SchemaError, QueryServices> {
  // The tag selects both the handler and its payload type; TypeScript cannot
  // correlate the two members of the closed call union.
  const handler = queryHandlers[call.tag] as (
    payload: unknown,
  ) => Effect.Effect<unknown, SqlError | Schema.SchemaError, QueryServices>
  return handler(call.payload)
}
