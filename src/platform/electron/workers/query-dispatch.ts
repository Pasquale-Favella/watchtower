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
import type { DbWorkerCall, DbWorkerTag } from '@/platform/electron/workers/rpc-operations.js'

const decodeUnknownResultSkillsThresholds = Schema.decodeUnknownResult(skillsThresholdsSchema)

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

/** The worker operations answered by an application query. */
export type LedgerQueryTag =
  | 'ledger-mcp:scope'
  | 'ledger-mcp:calls'
  | 'store:views'
  | 'store:projects'
  | 'store:sessions'
  | 'sessions:view'
  | 'pullRequests:view'
  | 'spend:view'
  | 'models:view'
  | 'compare:view'
  | 'optimize:view'
  | 'skills:view'
  | 'optimize:yield'
  | 'store:session'
  | 'store:analytics'
  | 'overview:query'
  | 'store:search'
  | 'export:csv'
  | 'export:json'

const LEDGER_QUERY_TAGS: ReadonlySet<DbWorkerTag> = new Set<LedgerQueryTag>([
  'ledger-mcp:scope',
  'ledger-mcp:calls',
  'store:views',
  'store:projects',
  'store:sessions',
  'sessions:view',
  'pullRequests:view',
  'spend:view',
  'models:view',
  'compare:view',
  'optimize:view',
  'skills:view',
  'optimize:yield',
  'store:session',
  'store:analytics',
  'overview:query',
  'store:search',
  'export:csv',
  'export:json',
])

export function isLedgerQueryCall(call: DbWorkerCall): call is DbWorkerCall<LedgerQueryTag> {
  return LEDGER_QUERY_TAGS.has(call.tag)
}

/** The transport chose a query; the application Effect runs in the worker's existing runtime. */
export function ledgerQueryRequest(
  call: DbWorkerCall<LedgerQueryTag>,
): Effect.Effect<unknown, SqlError | Schema.SchemaError, QueryServices> {
  switch (call.tag) {
    case 'ledger-mcp:scope':
      return queryLedgerMcpScope({
        scope: call.payload.scope,
        catalogue: captureModelPricingCatalogue(),
        proxyPaths: captureProxyPaths(),
      })

    case 'ledger-mcp:calls':
      return queryLedgerMcpCalls({
        ...call.payload,
        catalogue: captureModelPricingCatalogue(),
        proxyPaths: captureProxyPaths(),
      })

    case 'store:views':
      return queryDashboardViews({ catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() })

    case 'store:projects':
      return queryProjectRows({ catalogue: captureModelPricingCatalogue() })

    case 'store:sessions': {
      const filter = call.payload.filter ?? {}
      return querySessionRows({ catalogue: captureModelPricingCatalogue(), filter })
    }

    case 'sessions:view': {
      const { scope } = call.payload
      return querySessionsView({ scope, catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() })
    }

    case 'pullRequests:view': {
      const { scope } = call.payload
      return queryPullRequestsView({
        scope,
        catalogue: captureModelPricingCatalogue(),
        proxyPaths: captureProxyPaths(),
      })
    }

    case 'spend:view': {
      const { scope } = call.payload
      return querySpendView({ scope, catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() })
    }

    case 'models:view': {
      const { scope } = call.payload
      return queryModelsView({ scope, catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() })
    }

    case 'compare:view': {
      const { scope, pair } = call.payload
      return queryCompareView({
        scope,
        pair,
        catalogue: captureModelPricingCatalogue(),
        proxyPaths: captureProxyPaths(),
      })
    }

    case 'optimize:view': {
      const { scope } = call.payload
      return queryOptimizeView({ scope, catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() })
    }

    case 'skills:view': {
      const { scope, thresholds } = call.payload
      // Schema decoding requires positive integer thresholds and applies
      // defaults. Invalid IPC values use the default pair (ADR 0005).
      const parsed = decodeUnknownResultSkillsThresholds(thresholds)
      // Dismissals ride every fetch (ticket 25): the not-a-skill store filters
      // rejected patterns out of drafts AND opportunities before the gate.
      return querySkillsView({
        scope,
        thresholds: parsed._tag === 'Success' ? parsed.success : DEFAULT_SKILLS_THRESHOLDS,
        catalogue: captureModelPricingCatalogue(),
        proxyPaths: captureProxyPaths(),
      })
    }

    case 'optimize:yield': {
      const { scope } = call.payload
      return queryYieldView({ scope, catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() })
    }

    case 'store:session': {
      const { sessionId, sourceId } = call.payload
      return querySessionDetail({
        sessionId,
        sourceId,
        catalogue: captureModelPricingCatalogue(),
        proxyPaths: captureProxyPaths(),
      })
    }

    case 'store:analytics':
      return queryAnalyticalViews({ catalogue: captureModelPricingCatalogue(), proxyPaths: captureProxyPaths() })

    case 'overview:query': {
      const { scope } = call.payload
      return queryOverview({
        scope,
        catalogue: captureModelPricingCatalogue(),
        proxyPaths: captureProxyPaths(),
        localSavings: captureLocalModelSavings(),
      })
    }

    case 'store:search': {
      const { query } = call.payload
      return querySessionSearch({ query, catalogue: captureModelPricingCatalogue() })
    }

    case 'export:csv': {
      return queryExport({
        kind: 'csv',
        outputPath: call.payload.outputPath,
        catalogue: captureModelPricingCatalogue(),
        proxyPaths: captureProxyPaths(),
      })
    }

    case 'export:json': {
      return queryExport({
        kind: 'json',
        outputPath: call.payload.outputPath,
        catalogue: captureModelPricingCatalogue(),
        proxyPaths: captureProxyPaths(),
      })
    }
  }
}
