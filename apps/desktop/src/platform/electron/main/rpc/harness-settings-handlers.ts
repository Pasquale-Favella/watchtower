import { type HarnessSettingsError, HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import { HarnessSnapshot } from '@watchtower/infrastructure/agent-harnesses/snapshot'
import {
  HarnessSettingsRpcError,
  HarnessSettingsRpcGroup,
  harnessSettingsRpcMessages,
} from '@watchtower/shared/rpc/harness-settings'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'

type RpcCode = HarnessSettingsRpcError['code']

const rpcCode: Record<HarnessSettingsError['code'], RpcCode> = {
  'encryption-unavailable': 'encryption-unavailable',
  'encryption-failed': 'persist-failed',
  'decryption-failed': 'unavailable',
  'missing-secret': 'missing-secret',
  'invalid-settings': 'invalid-request',
  'persist-failed': 'persist-failed',
  'duplicate-instance': 'duplicate-instance',
  'unknown-instance': 'unknown-instance',
}

const rpcError = (code: RpcCode) => new HarnessSettingsRpcError({ code, message: harnessSettingsRpcMessages[code] })

const guardUpdate = rpcBoundary({
  op: 'rpc.harness-settings',
  expected: (error: HarnessSettingsError) => rpcError(rpcCode[error.code]),
  unexpected: () => rpcError('unavailable'),
}).effect
/** Refresh failures carry no contract of their own: every one is logged and reported as `unavailable`. */
const guardRefresh = rpcBoundary({
  op: 'rpc.harness-settings.refresh',
  expected: () => undefined,
  unexpected: () => rpcError('unavailable'),
}).effect

/** Thin transport over the main-owned store and the composed Harness refresh. */
export function harnessSettingsHandlers(options: { readonly refresh?: Effect.Effect<void, unknown> } = {}) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const store = yield* HarnessSettingsStore
      const snapshot = yield* HarnessSnapshot
      const refresh = options.refresh ?? snapshot.refresh().pipe(Effect.asVoid)
      return HarnessSettingsRpcGroup.toLayer({
        'harnessSettings:get': () => store.view,
        'harnessSettings:update': mutation => guardUpdate(store.apply(mutation)),
        'harnessSettings:refresh': () => guardRefresh(refresh),
      })
    }),
  )
}
