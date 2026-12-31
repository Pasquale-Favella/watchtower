import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { pairedBrowserSchema, pairingCodeSchema } from '../schemas/paired-browsers.js'

const errorMessages = {
  'too-many': 'Too many browsers are paired. Remove one first.',
  'storage-failed': 'The list of browsers could not be saved.',
} as const

export class PairedBrowsersRpcError extends Schema.TaggedError<PairedBrowsersRpcError>()('PairedBrowsersRpcError', {
  code: Schema.Literals(['too-many', 'storage-failed']),
}) {
  override get message(): string {
    return errorMessages[this.code]
  }
}

/** The browsers that may use this server (ADR 0069). */
export const PairedBrowsersRpcGroup = RpcGroup.make(
  Rpc.make('browsers:list', { success: Schema.Array(pairedBrowserSchema) }),
  /** A new code replaces the one before it. */
  Rpc.make('browsers:pair', { success: pairingCodeSchema, error: PairedBrowsersRpcError }),
  /** Also closes what the browser has open. */
  Rpc.make('browsers:remove', { payload: { id: Schema.String }, success: Schema.Void, error: PairedBrowsersRpcError }),
)
