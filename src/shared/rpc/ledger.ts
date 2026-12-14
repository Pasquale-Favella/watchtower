import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { ledgerRebuildResultSchema, ledgerStatusSchema } from '@/shared/schemas/ledger-status.js'

const ledgerRpcMessages = {
  'not-damaged': 'The usage ledger is not damaged.',
  unavailable: 'The usage ledger is unavailable.',
  'move-failed': 'The damaged ledger file could not be moved aside.',
  'restart-failed': 'The new ledger could not be opened.',
  'reveal-failed': 'The ledger folder could not be opened.',
} as const
export type LedgerRpcErrorCode = keyof typeof ledgerRpcMessages

/** Safe failures of the ledger status and recovery calls. No paths or causes cross. */
export class LedgerRpcError extends Schema.TaggedError<LedgerRpcError>()('LedgerRpcError', {
  code: Schema.Literals(['not-damaged', 'unavailable', 'move-failed', 'restart-failed', 'reveal-failed']),
  message: Schema.Literals([
    ledgerRpcMessages['not-damaged'],
    ledgerRpcMessages.unavailable,
    ledgerRpcMessages['move-failed'],
    ledgerRpcMessages['restart-failed'],
    ledgerRpcMessages['reveal-failed'],
  ]),
}) {
  static of(code: LedgerRpcErrorCode): LedgerRpcError {
    return new LedgerRpcError({ code, message: ledgerRpcMessages[code] })
  }
}

/**
 * The usage ledger's state and its recovery (application window only). `ledger:status` streams the current state
 * first, then every change. `ledger:rebuild` moves a damaged file aside and opens a new ledger; `ledger:reveal`
 * shows the ledger file in the system file manager.
 */
export const LedgerRpcGroup = RpcGroup.make(
  Rpc.make('ledger:status', { success: ledgerStatusSchema, error: LedgerRpcError, stream: true }),
  Rpc.make('ledger:rebuild', { success: ledgerRebuildResultSchema, error: LedgerRpcError }),
  Rpc.make('ledger:reveal', { success: Schema.Void, error: LedgerRpcError }),
)
