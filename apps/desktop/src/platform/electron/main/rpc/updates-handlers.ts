import { rpcBoundary } from '@watchtower/infrastructure/rpc/rpc-boundary'
import { NativeRpcError, UpdatesRpcGroup } from '@watchtower/shared/rpc/native'
import type { UpdateStatus } from '@watchtower/shared/schemas/updates'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { AppUpdates } from '@/platform/electron/main/updates.js'

const operationFailed = () => new NativeRpcError({ code: 'operation-failed', message: 'Native operation failed' })

/** Every updater failure is unexpected: it is logged with its cause and crosses as the fixed wire error. */
const boundary = rpcBoundary({ op: 'rpc.native', expected: () => undefined, unexpected: operationFailed })

export interface UpdateRpcCapabilities<R = never> {
  readonly getUpdateStatus: () => Effect.Effect<UpdateStatus, unknown, R>
  readonly checkForUpdates: () => Effect.Effect<UpdateStatus, unknown, R>
  readonly downloadUpdate: () => Effect.Effect<UpdateStatus, unknown, R>
  readonly installUpdate: () => Effect.Effect<UpdateStatus, unknown, R>
}

/** The updater lives in the shell (ADR 0060): it replaces the app the shell runs. */
export function updatesRpcHandlers<R>(capabilities: UpdateRpcCapabilities<R>) {
  return UpdatesRpcGroup.toLayer({
    'updates:status': () => boundary.effect(Effect.suspend(capabilities.getUpdateStatus)),
    'updates:check': () => boundary.effect(Effect.suspend(capabilities.checkForUpdates)),
    'updates:download': () => boundary.effect(Effect.suspend(capabilities.downloadUpdate)),
    'updates:install': () => boundary.effect(Effect.suspend(capabilities.installUpdate)),
  })
}

/** The updater's handlers over the shell's AppUpdates. */
export const updatesHandlers = Layer.unwrap(
  Effect.map(AppUpdates, updates =>
    updatesRpcHandlers({
      getUpdateStatus: () => updates.status,
      checkForUpdates: () => updates.check,
      downloadUpdate: () => updates.download,
      installUpdate: () => updates.install,
    }),
  ),
)
