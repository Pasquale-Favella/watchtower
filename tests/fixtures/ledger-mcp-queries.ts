import type { EngineRuntime } from '../../src/infrastructure/runtime/engine-runtime.js'
import { isLedgerQueryCall, ledgerQueryRequest } from '../../src/platform/electron/workers/query-dispatch.js'
import type { DbWorkerCall, DbWorkerResult, DbWorkerTag } from '../../src/platform/electron/workers/rpc-operations.js'
import { createLedgerMcpQueries, type LedgerMcpQueries } from '../../src/platform/mcp/query-api.js'

export function fixtureLedgerMcpQueries(runtime: EngineRuntime): LedgerMcpQueries {
  return createLedgerMcpQueries({
    call: async <Tag extends DbWorkerTag>(call: DbWorkerCall<Tag>) => {
      const typed = call as DbWorkerCall
      if (!isLedgerQueryCall(typed)) throw new Error(`Unexpected ledger MCP read: ${call.tag}`)
      return (await runtime.runPromise(ledgerQueryRequest(typed))) as DbWorkerResult<Tag>
    },
  })
}
