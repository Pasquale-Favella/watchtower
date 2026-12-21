import type { LedgerMcpCall, LedgerMcpScopeResult } from '@watchtower/shared/schemas/ledger-mcp-results'
import type { ModelsPayload } from '@watchtower/shared/schemas/models'
import type { OverviewPayload, OverviewScope } from '@watchtower/shared/schemas/overview'
import type { SkillsPayload } from '@watchtower/shared/schemas/skills'
import type { SessionRow } from '@watchtower/shared/schemas/views'
import type { LedgerMcpCallsInput } from '@watchtower/core/analytics/projections/ledger-mcp-calculation'
import type { DbWorkerClient } from '@/platform/electron/workers/client.js'
import type { DbWorkerCall, DbWorkerResult } from '@/platform/electron/workers/rpc-operations.js'

export type { LedgerMcpCallsInput } from '@watchtower/core/analytics/projections/ledger-mcp-calculation'

/** Read-only Promise boundary for MCP handlers. */
export interface LedgerMcpQueries {
  scope(scope: OverviewScope, signal?: AbortSignal): Promise<LedgerMcpScopeResult>
  overview(scope: OverviewScope, signal?: AbortSignal): Promise<OverviewPayload>
  sessions(scope: OverviewScope, signal?: AbortSignal): Promise<SessionRow[]>
  models(scope: OverviewScope, signal?: AbortSignal): Promise<ModelsPayload>
  skills(scope: OverviewScope, signal?: AbortSignal): Promise<SkillsPayload>
  calls(input: LedgerMcpCallsInput, signal?: AbortSignal): Promise<LedgerMcpCall[]>
}

/** The typed db-worker reads the adapter needs. Electron supplies `DbWorkerClient`; a standalone query fixture can
 * supply `call` alone. */
export type LedgerMcpWorker = Pick<DbWorkerClient, 'call'> & Partial<Pick<DbWorkerClient, 'callRead'>>

type LedgerMcpReadTag =
  'ledger-mcp:scope' | 'overview:query' | 'sessions:view' | 'models:view' | 'skills:view' | 'ledger-mcp:calls'

export function createLedgerMcpQueries(worker: LedgerMcpWorker): LedgerMcpQueries {
  // The worker's typed RPC transport validates these results before returning them.
  async function read<Tag extends LedgerMcpReadTag>(
    call: DbWorkerCall<Tag>,
    signal?: AbortSignal,
  ): Promise<NonNullable<DbWorkerResult<Tag>>> {
    signal?.throwIfAborted()
    const value = signal && worker.callRead ? await worker.callRead(call, signal) : await worker.call(call)
    if (value == null) throw new Error('Ledger MCP query returned no result')
    return value
  }

  return {
    scope: (scope, signal) => read({ tag: 'ledger-mcp:scope', payload: { scope } }, signal),
    overview: (scope, signal) => read({ tag: 'overview:query', payload: { scope } }, signal),
    sessions: (scope, signal) => read({ tag: 'sessions:view', payload: { scope } }, signal),
    models: (scope, signal) => read({ tag: 'models:view', payload: { scope } }, signal),
    skills: (scope, signal) => read({ tag: 'skills:view', payload: { scope } }, signal),
    calls: (input, signal) => read({ tag: 'ledger-mcp:calls', payload: input }, signal),
  }
}
