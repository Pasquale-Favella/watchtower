import type { EngineRuntime } from '@watchtower/infrastructure/runtime/engine-runtime'

import { createLedgerMcpQueries, type LedgerMcpQueries } from '../../src/mcp/query-api.js'
import { isLedgerQueryCall, ledgerQueryRequest } from '../../src/workers/query-dispatch.js'
import type { DbWorkerCall, DbWorkerResult, DbWorkerTag } from '../../src/workers/rpc-operations.js'

export function fixtureLedgerMcpQueries(runtime: EngineRuntime): LedgerMcpQueries {
  return createLedgerMcpQueries({
    call: async <Tag extends DbWorkerTag>(call: DbWorkerCall<Tag>) => {
      const typed = call as DbWorkerCall
      if (!isLedgerQueryCall(typed)) throw new Error(`Unexpected ledger MCP read: ${call.tag}`)
      return (await runtime.runPromise(ledgerQueryRequest(typed))) as DbWorkerResult<Tag>
    },
  })
}
