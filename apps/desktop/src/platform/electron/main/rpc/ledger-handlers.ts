import { LedgerRpcError, LedgerRpcGroup } from '@watchtower/shared/rpc/ledger'
import * as Effect from 'effect/Effect'

import { type LedgerRebuildError, LedgerWorker } from '@/platform/electron/main/ledger-worker.js'
import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'

export interface LedgerHandlerOptions {
  /** Shows the ledger file in the system file manager (`shell.showItemInFolder`). */
  readonly revealFile: (filename: string) => Effect.Effect<void, unknown>
}

// A rebuild's typed failure is expected and already logged by the ledger owner; anything else is a main-side bug.
const rebuildBoundary = rpcBoundary({
  op: 'rpc.ledger',
  expected: (error: LedgerRebuildError) => LedgerRpcError.of(error.code),
  unexpected: () => LedgerRpcError.of('restart-failed'),
})
const revealBoundary = rpcBoundary({
  op: 'rpc.ledger',
  expected: () => LedgerRpcError.of('reveal-failed'),
  unexpected: () => LedgerRpcError.of('reveal-failed'),
})

/** The ledger's status and its recovery actions for the application window. */
export function ledgerHandlers(options: LedgerHandlerOptions) {
  return LedgerRpcGroup.toLayer(
    Effect.gen(function* () {
      const ledger = yield* LedgerWorker
      return {
        'ledger:status': () => ledger.statusChanges,
        'ledger:rebuild': () => rebuildBoundary.effect(ledger.rebuild),
        'ledger:reveal': () => revealBoundary.effect(options.revealFile(ledger.filename)),
      }
    }),
  )
}
