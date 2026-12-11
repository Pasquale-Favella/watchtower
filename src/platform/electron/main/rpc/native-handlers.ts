import * as Effect from 'effect/Effect'

import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'
import { NativeRpcError, NativeRpcGroup } from '@/shared/rpc/native.js'
import type { ExportResult } from '@/shared/schemas/export.js'
import type { ScanResult } from '@/shared/schemas/ipc.js'
import type { LedgerMcpConnection, LedgerMcpStartupMode, LedgerMcpStatus } from '@/shared/schemas/ledger-mcp.js'
import type {
  SkillsDismissalRequest,
  SkillsDismissalResult,
  SkillsSaveRequest,
  SkillsSaveResult,
} from '@/shared/schemas/skills.js'
import type { AppVersion, UpdateStatus } from '@/shared/schemas/updates.js'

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

function invoke<A, R>(operation: () => Effect.Effect<A, unknown, R>): Effect.Effect<A, NativeRpcError, R> {
  return boundary.effect(Effect.suspend(operation))
}

export function nativeHandlers<R>(capabilities: NativeRpcCapabilities<R>) {
  return NativeRpcGroup.toLayer({
    'scan:start': options => invoke(() => capabilities.startScan(options)),
    'scan:active': () => invoke(capabilities.isScanActive),
    'updates:status': () => invoke(capabilities.getUpdateStatus),
    'updates:check': () => invoke(capabilities.checkForUpdates),
    'updates:download': () => invoke(capabilities.downloadUpdate),
    'updates:install': () => invoke(capabilities.installUpdate),
    export: request => invoke(() => capabilities.exportData(request)),
    'ledger-mcp:status': () => invoke(capabilities.getLedgerMcpStatus),
    'ledger-mcp:startup:set': ({ mode }) => invoke(() => capabilities.setLedgerMcpStartupMode(mode)),
    'ledger-mcp:connection': () => invoke(capabilities.getLedgerMcpConnection),
    'ledger-mcp:token:regenerate': () => invoke(capabilities.regenerateLedgerMcpToken),
    'app:version': () => invoke(capabilities.getAppVersion),
    'skills:dismiss': request => invoke(() => capabilities.dismissSkill(request)),
    'skills:save': request => invoke(() => capabilities.saveSkill(request)),
  })
}
