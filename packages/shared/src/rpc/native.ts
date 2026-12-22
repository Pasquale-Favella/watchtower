import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { exportResultSchema } from '../schemas/export.js'
import { scanResultSchema } from '../schemas/ipc.js'
import { ledgerMcpStartupModeSchema } from '../schemas/ledger-mcp.js'
import { ledgerMcpConnectionSchema, ledgerMcpStatusSchema } from '../schemas/ledger-mcp.js'
import { LedgerUnavailable } from '../schemas/ledger-status.js'
import {
  skillsDismissalRequestSchema,
  skillsDismissalResultSchema,
  skillsSaveRequestSchema,
  skillsSaveResultSchema,
} from '../schemas/skills.js'
import { appVersionSchema, updateStatusSchema } from '../schemas/updates.js'

/** Has no cause or details on purpose: they could disclose paths, credentials or SQL. */
export class NativeRpcError extends Schema.TaggedError<NativeRpcError>()('NativeRpcError', {
  code: Schema.Literal('operation-failed'),
  message: Schema.Literal('Native operation failed'),
}) {}

/** The ledger case is kept apart so the window can show the ledger's state. */
export const NativeCallError = Schema.Union([NativeRpcError, LedgerUnavailable])
export type NativeCallError = NativeRpcError | LedgerUnavailable

const scanOptionsSchema = Schema.Struct({ provider: Schema.optional(Schema.String) })
const exportRequestSchema = Schema.Struct({
  format: Schema.Literals(['csv', 'json']),
  destination: Schema.optional(Schema.String),
})

export const StartScan = Rpc.make('scan:start', {
  payload: scanOptionsSchema,
  success: scanResultSchema,
  error: NativeCallError,
})

/** The updater belongs to the desktop shell (ADR 0060). */
export const UpdatesRpcGroup = RpcGroup.make(
  Rpc.make('updates:status', { success: updateStatusSchema, error: NativeRpcError }),
  Rpc.make('updates:check', { success: updateStatusSchema, error: NativeRpcError }),
  Rpc.make('updates:download', { success: updateStatusSchema, error: NativeRpcError }),
  Rpc.make('updates:install', { success: updateStatusSchema, error: NativeRpcError }),
)

export const ServerNativeRpcGroup = RpcGroup.make(
  StartScan,
  Rpc.make('scan:active', { success: Schema.Boolean, error: NativeCallError }),
  Rpc.make('export', { payload: exportRequestSchema, success: exportResultSchema, error: NativeCallError }),
  Rpc.make('ledger-mcp:status', { success: ledgerMcpStatusSchema, error: NativeCallError }),
  Rpc.make('ledger-mcp:startup:set', {
    payload: { mode: ledgerMcpStartupModeSchema },
    success: ledgerMcpStatusSchema,
    error: NativeCallError,
  }),
  Rpc.make('ledger-mcp:connection', { success: ledgerMcpConnectionSchema, error: NativeCallError }),
  Rpc.make('ledger-mcp:token:regenerate', { success: ledgerMcpStatusSchema, error: NativeCallError }),
  Rpc.make('app:version', { success: appVersionSchema, error: NativeRpcError }),
  Rpc.make('skills:dismiss', {
    payload: skillsDismissalRequestSchema,
    success: skillsDismissalResultSchema,
    error: NativeCallError,
  }),
  Rpc.make('skills:save', { payload: skillsSaveRequestSchema, success: skillsSaveResultSchema, error: NativeRpcError }),
)

export const NativeRpcGroup = ServerNativeRpcGroup.merge(UpdatesRpcGroup)
