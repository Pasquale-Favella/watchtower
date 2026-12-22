import { rpcBoundary } from '@watchtower/infrastructure/rpc/rpc-boundary'
import { LedgerRpcError, LedgerRpcGroup } from '@watchtower/shared/rpc/ledger'
import * as Effect from 'effect/Effect'

import { type LedgerRebuildError, LedgerWorker } from '../ledger-worker.js'

export interface LedgerHandlerOptions {
  readonly revealFile: (filename: string) => Effect.Effect<void, unknown>
}

// A typed failure is already logged by the ledger owner.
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
