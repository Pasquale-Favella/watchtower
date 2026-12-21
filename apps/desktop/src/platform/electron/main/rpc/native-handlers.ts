import { type NativeCallError, NativeRpcError, NativeRpcGroup } from '@watchtower/shared/rpc/native'
import type { ExportResult } from '@watchtower/shared/schemas/export'
import type { ScanResult } from '@watchtower/shared/schemas/ipc'
import type { LedgerMcpConnection, LedgerMcpStartupMode, LedgerMcpStatus } from '@watchtower/shared/schemas/ledger-mcp'
import { LedgerUnavailable } from '@watchtower/shared/schemas/ledger-status'
import type {
  SkillsDismissalRequest,
  SkillsDismissalResult,
  SkillsSaveRequest,
  SkillsSaveResult,
} from '@watchtower/shared/schemas/skills'
import type { AppVersion, UpdateStatus } from '@watchtower/shared/schemas/updates'
import * as Effect from 'effect/Effect'

import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'

/** Explicit main-process capabilities. Implementations stay with the owners of
 * dialogs, updater state, credentials, the ledger, and harness processes. */
export interface NativeRpcCapabilities<R = never> {
  readonly startScan: (options: { readonly provider?: string }) => Effect.Effect<ScanResult, unknown, R>
  readonly isScanActive: () => Effect.Effect<boolean, unknown, R>
  readonly getUpdateStatus: () => Effect.Effect<UpdateStatus, unknown, R>
  readonly checkForUpdates: () => Effect.Effect<UpdateStatus, unknown, R>
  readonly downloadUpdate: () => Effect.Effect<UpdateStatus, unknown, R>
  readonly installUpdate: () => Effect.Effect<UpdateStatus, unknown, R>
  readonly exportData: (request: {
    readonly format: 'csv' | 'json'
    readonly destination?: string
  }) => Effect.Effect<ExportResult, unknown, R>
  readonly getLedgerMcpStatus: () => Effect.Effect<LedgerMcpStatus, unknown, R>
  readonly setLedgerMcpStartupMode: (mode: LedgerMcpStartupMode) => Effect.Effect<LedgerMcpStatus, unknown, R>
  readonly getLedgerMcpConnection: () => Effect.Effect<LedgerMcpConnection, unknown, R>
  readonly regenerateLedgerMcpToken: () => Effect.Effect<LedgerMcpStatus, unknown, R>
  readonly getAppVersion: () => Effect.Effect<AppVersion, unknown, R>
  readonly dismissSkill: (request: SkillsDismissalRequest) => Effect.Effect<SkillsDismissalResult, unknown, R>
  readonly saveSkill: (request: SkillsSaveRequest) => Effect.Effect<SkillsSaveResult, unknown, R>
}

const operationFailed = () => new NativeRpcError({ code: 'operation-failed', message: 'Native operation failed' })

/** A db-worker request that failed with its own typed error. The worker logs its failures where they happen, so here
 *  they are an expected outcome of the call. */
const isWorkerFailure = (error: unknown): boolean => hasTag(error, 'DbWorkerRequestError')

/** `LedgerMcpUnavailableError` from the capability owner: the local endpoint did not start and logged why itself.
 *  Matched by tag so this boundary does not load the capability owner's dependencies. */
const isLedgerMcpUnavailable = (error: unknown): boolean => hasTag(error, 'LedgerMcpUnavailableError')

function hasTag(error: unknown, tag: string): boolean {
  return typeof error === 'object' && error !== null && '_tag' in error && error._tag === tag
}

/** The ledger refused the call because it is damaged or being rebuilt: directly (the ledger's readiness), or inside a
 *  db-worker request failure. */
function ledgerUnavailable(error: unknown): LedgerUnavailable | undefined {
  if (error instanceof LedgerUnavailable) return error
  if (isWorkerFailure(error) && typeof error === 'object' && error !== null && 'cause' in error)
    return error.cause instanceof LedgerUnavailable ? error.cause : undefined
  return undefined
}

/** Every failure crosses as the one fixed, secret-free wire error. Worker failures and an unavailable ledger MCP
 *  endpoint are expected and not logged; any other failure (a dialog, the updater) and every defect is logged with
 *  its cause.
 *  Interruption remains interruption so closing a caller can cancel its scoped operation. */
const boundary = rpcBoundary({
  op: 'rpc.native',
  expected: (error: unknown) =>
    isWorkerFailure(error) || isLedgerMcpUnavailable(error) ? operationFailed() : undefined,
  unexpected: operationFailed,
})

/** The boundary of ledger-backed operations: a call the ledger refused crosses as `LedgerUnavailable`, so the window
 *  shows the ledger's state; everything else crosses as in `boundary`. */
const ledgerBoundary = rpcBoundary<unknown, NativeCallError>({
  op: 'rpc.native',
  expected: (error: unknown) =>
    ledgerUnavailable(error) ??
    (isWorkerFailure(error) || isLedgerMcpUnavailable(error) ? operationFailed() : undefined),
  unexpected: operationFailed,
})

function invoke<A, R>(operation: () => Effect.Effect<A, unknown, R>): Effect.Effect<A, NativeRpcError, R> {
  return boundary.effect(Effect.suspend(operation))
}

function invokeLedger<A, R>(operation: () => Effect.Effect<A, unknown, R>): Effect.Effect<A, NativeCallError, R> {
  return ledgerBoundary.effect(Effect.suspend(operation))
}

export function nativeHandlers<R>(capabilities: NativeRpcCapabilities<R>) {
  return NativeRpcGroup.toLayer({
    'scan:start': options => invokeLedger(() => capabilities.startScan(options)),
    'scan:active': () => invokeLedger(capabilities.isScanActive),
    'updates:status': () => invoke(capabilities.getUpdateStatus),
    'updates:check': () => invoke(capabilities.checkForUpdates),
    'updates:download': () => invoke(capabilities.downloadUpdate),
    'updates:install': () => invoke(capabilities.installUpdate),
    export: request => invokeLedger(() => capabilities.exportData(request)),
    'ledger-mcp:status': () => invokeLedger(capabilities.getLedgerMcpStatus),
    'ledger-mcp:startup:set': ({ mode }) => invokeLedger(() => capabilities.setLedgerMcpStartupMode(mode)),
    'ledger-mcp:connection': () => invokeLedger(capabilities.getLedgerMcpConnection),
    'ledger-mcp:token:regenerate': () => invokeLedger(capabilities.regenerateLedgerMcpToken),
    'app:version': () => invoke(capabilities.getAppVersion),
    'skills:dismiss': request => invokeLedger(() => capabilities.dismissSkill(request)),
    'skills:save': request => invoke(() => capabilities.saveSkill(request)),
  })
}
