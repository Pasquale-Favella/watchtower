import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { type HarnessSettingsError, HarnessSettingsStore } from '@/core/ports/harness-settings.js'
import { HarnessSnapshot } from '@/infrastructure/agent-harnesses/snapshot.js'
import {
  HarnessSettingsRpcError,
  HarnessSettingsRpcGroup,
  harnessSettingsRpcMessages,
} from '@/shared/rpc/harness-settings.js'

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

/** Thin transport over the main-owned store and the composed Harness refresh. */
export function harnessSettingsHandlers(options: { readonly refresh?: Effect.Effect<void, unknown> } = {}) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const store = yield* HarnessSettingsStore
      const snapshot = yield* HarnessSnapshot
      const refresh = options.refresh ?? snapshot.refresh().pipe(Effect.asVoid)
      return HarnessSettingsRpcGroup.toLayer({
        'harnessSettings:get': () => store.view,
        'harnessSettings:update': mutation =>
          store.apply(mutation).pipe(Effect.mapError(error => rpcError(rpcCode[error.code]))),
        'harnessSettings:refresh': () => refresh.pipe(Effect.mapError(() => rpcError('unavailable'))),
      })
    }),
  )
}
