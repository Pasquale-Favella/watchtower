import type { EngineRuntime } from '../../src/infrastructure/runtime/engine-runtime.js'
import { isLedgerQueryCall, ledgerQueryRequest } from '../../src/platform/electron/workers/query-dispatch.js'
import { type DbWorkerCall, legacyWorkerCall } from '../../src/platform/electron/workers/rpc-operations.js'
import { createLedgerMcpQueries, type LedgerMcpQueries } from '../../src/platform/mcp/query-api.js'
import { WorkerRpcError } from '../../src/shared/rpc/worker.js'

export function fixtureLedgerMcpQueries(runtime: EngineRuntime): LedgerMcpQueries {
  return createLedgerMcpQueries({
    request: async (op, ...args) => {
      const call: DbWorkerCall | WorkerRpcError = legacyWorkerCall(op, args)
      if (call instanceof WorkerRpcError || !isLedgerQueryCall(call))
        throw new Error(`Unexpected ledger MCP read: ${op}`)
      return runtime.runPromise(ledgerQueryRequest(call))
    },
  })
}
