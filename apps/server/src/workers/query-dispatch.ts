import { queryCompareView } from '@watchtower/core/application/queries/compare-query'
import { queryExport } from '@watchtower/core/application/queries/export-query'
import { queryLedgerMcpCalls, queryLedgerMcpScope } from '@watchtower/core/application/queries/ledger-mcp-query'
import { queryModelsView } from '@watchtower/core/application/queries/models-query'
import { queryOptimizeView } from '@watchtower/core/application/queries/optimize-query'
import { queryOverview } from '@watchtower/core/application/queries/overview-query'
import { queryPullRequestsView } from '@watchtower/core/application/queries/pull-requests-query'
import { querySessionDetail } from '@watchtower/core/application/queries/session-detail-query'
import { querySessionSearch } from '@watchtower/core/application/queries/session-search-query'
import { querySessionsView } from '@watchtower/core/application/queries/sessions-query'
import { querySkillsView } from '@watchtower/core/application/queries/skills-query'
import { querySpendView } from '@watchtower/core/application/queries/spend-query'
import { queryProjectRows, querySessionRows } from '@watchtower/core/application/queries/store-row-queries'
import { queryAnalyticalViews, queryDashboardViews } from '@watchtower/core/application/queries/view-queries'
import { queryYieldView } from '@watchtower/core/application/queries/yield-query'
import type { AssistantSetup } from '@watchtower/core/ports/assistant-setup'
import type { ExportFiles } from '@watchtower/core/ports/export-files'
import type { LedgerExportReads } from '@watchtower/core/ports/ledger-export-reads'
import type { LedgerSessionReads } from '@watchtower/core/ports/ledger-session-reads'
import type { LedgerViewReads } from '@watchtower/core/ports/ledger-view-reads'
import type { PricingDiagnostics } from '@watchtower/core/ports/pricing-diagnostics'
import type { LedgerConfig, LedgerQueries } from '@watchtower/core/ports/repository'
import type { RepositoryInspection } from '@watchtower/core/ports/repository-inspection'
import {
  captureLocalModelSavings,
  captureModelPricingCatalogue,
  captureProxyPaths,
} from '@watchtower/infrastructure/pricing/models'
import type { WorkerQueryRpcs } from '@watchtower/shared/rpc/worker'
import { DEFAULT_SKILLS_THRESHOLDS, skillsThresholdsSchema } from '@watchtower/shared/schemas/skills'
import type * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type { SqlError } from 'effect/sql/SqlError'

import type { DbWorkerCall, OperationHandlers } from './rpc-operations.js'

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

export type LedgerQueryTag = keyof QueryHandlers

/** Each query reads the pricing catalogue when it runs. */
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
    // Invalid thresholds fall back to the default pair.
    const parsed = decodeSkillsThresholds(thresholds)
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

export function ledgerQueryRequest(
  call: DbWorkerCall<LedgerQueryTag>,
): Effect.Effect<unknown, SqlError | Schema.SchemaError, QueryServices> {
  // TypeScript cannot correlate the tag and the payload of the call union.
  const handler = queryHandlers[call.tag] as (
    payload: unknown,
  ) => Effect.Effect<unknown, SqlError | Schema.SchemaError, QueryServices>
  return handler(call.payload)
}
