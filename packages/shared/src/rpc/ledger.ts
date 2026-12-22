import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { ledgerRebuildResultSchema, ledgerStatusSchema } from '../schemas/ledger-status.js'

const ledgerRpcMessages = {
  'not-damaged': 'The usage ledger is not damaged.',
  unavailable: 'The usage ledger is unavailable.',
  'move-failed': 'The damaged ledger file could not be moved aside.',
  'restart-failed': 'The new ledger could not be opened.',
  'reveal-failed': 'The ledger folder could not be opened.',
} as const
export type LedgerRpcErrorCode = keyof typeof ledgerRpcMessages

/** No paths or causes cross. */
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
 * `ledger:status` streams the current state first, then changes. `ledger:rebuild` moves a damaged
 * file aside, never deletes it.
 */
export const LedgerRpcGroup = RpcGroup.make(
  Rpc.make('ledger:status', { success: ledgerStatusSchema, error: LedgerRpcError, stream: true }),
  Rpc.make('ledger:rebuild', { success: ledgerRebuildResultSchema, error: LedgerRpcError }),
  Rpc.make('ledger:reveal', { success: Schema.Void, error: LedgerRpcError }),
)
