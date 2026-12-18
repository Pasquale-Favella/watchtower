import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { CommandRunner } from '@/core/ports/process.js'
import { type SourceControlSettingsError, SourceControlSettingsStore } from '@/core/ports/source-control-settings.js'
import { discoverSourceControl } from '@/infrastructure/filesystem/source-control-discovery.js'
import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'
import {
  SourceControlRpcGroup,
  SourceControlSettingsRpcError,
  sourceControlSettingsRpcMessages,
} from '@/shared/rpc/source-control.js'

type RpcCode = SourceControlSettingsRpcError['code']

const rpcCode: Record<SourceControlSettingsError['code'], RpcCode> = {
  'encryption-unavailable': 'encryption-unavailable',
  'encryption-failed': 'persist-failed',
  'decryption-failed': 'unavailable',
  'invalid-settings': 'invalid-request',
  'persist-failed': 'persist-failed',
  'built-in-host': 'built-in-host',
  'unknown-host': 'unknown-host',
}

const rpcError = (code: RpcCode) =>
  new SourceControlSettingsRpcError({ code, message: sourceControlSettingsRpcMessages[code] })

const guardUpdate = rpcBoundary({
  op: 'rpc.source-control',
  expected: (error: SourceControlSettingsError) => rpcError(rpcCode[error.code]),
  unexpected: () => rpcError('unavailable'),
}).effect

/**
 * Read-only discovery of Git and the forge CLIs, and the main-owned source control settings. Each discovery spawns
 * the tools again: sign-in changes outside the app.
 */
export const sourceControlHandlers = Layer.unwrap(
  Effect.gen(function* () {
    const runner = yield* CommandRunner
    const settings = yield* SourceControlSettingsStore
    return SourceControlRpcGroup.toLayer({
      'sourceControl:discover': () => discoverSourceControl.pipe(Effect.provideService(CommandRunner, runner)),
      'sourceControl:settings': () => settings.view,
      'sourceControl:updateSettings': mutation => guardUpdate(settings.apply(mutation)),
    })
  }),
)
