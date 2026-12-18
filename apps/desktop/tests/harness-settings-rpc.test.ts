import { SecretCipher } from '@watchtower/core/ports/secret-cipher'
import { HarnessSnapshot } from '@watchtower/infrastructure/agent-harnesses/snapshot'
import { ApplicationRpcGroup } from '@watchtower/shared/rpc/application'
import { HarnessMaintenanceRpcGroup } from '@watchtower/shared/rpc/harness-maintenance'
import { HarnessSettingsRpcError, HarnessSettingsRpcGroup } from '@watchtower/shared/rpc/harness-settings'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'

import {
  harnessSettingsMemoryPersistence,
  harnessSettingsStoreLayer,
} from '../src/platform/electron/main/harness-settings-store.js'
import { harnessMaintenanceHandlers } from '../src/platform/electron/main/rpc/harness-maintenance-handlers.js'
import { harnessSettingsHandlers } from '../src/platform/electron/main/rpc/harness-settings-handlers.js'

const cipher = Layer.succeed(
  SecretCipher,
  SecretCipher.of({
    isAvailable: Effect.succeed(true),
    encrypt: plaintext => Effect.succeed(Buffer.from(plaintext).reverse().toString('base64')),
    decrypt: ciphertext => Effect.succeed(Buffer.from(ciphertext, 'base64').reverse().toString()),
  }),
)

function fixture() {
  let refreshes = 0
  const snapshot = Layer.succeed(
    HarnessSnapshot,
    HarnessSnapshot.of({
      current: () => Effect.succeed([]),
      list: () => Effect.succeed([]),
      refresh: () =>
        Effect.sync(() => {
          refreshes += 1
          return []
        }),
      get: () => Effect.succeed(undefined),
      reportAuth: () => Effect.void,
      start: () => Effect.void,
      shutdown: () => Effect.void,
    }),
  )
  const persistence = harnessSettingsMemoryPersistence()
  const store = harnessSettingsStoreLayer({ persistence }).pipe(Layer.provide(cipher))
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(harnessSettingsHandlers(), harnessMaintenanceHandlers()).pipe(
      Layer.provide(Layer.merge(store, snapshot)),
    ),
  )
  return { runtime, persistence, refreshes: () => refreshes }
}

describe('harness settings RPC', () => {
  it('is part of the application group', () => {
    for (const tag of ['harnessSettings:get', 'harnessSettings:update', 'harnessSettings:refresh']) {
      expect(HarnessSettingsRpcGroup.requests.has(tag)).toBe(true)
      expect(ApplicationRpcGroup.requests.has(tag)).toBe(true)
    }
    for (const tag of ['harnessMaintenance:list', 'harnessMaintenance:check', 'harnessMaintenance:update'])
      expect(ApplicationRpcGroup.requests.has(tag)).toBe(true)
  })

  it('reads, updates and refreshes without returning sensitive values', async () => {
    const { runtime, persistence, refreshes } = fixture()
    try {
      const result = await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* RpcTest.makeClient(HarnessSettingsRpcGroup)
            const initial = yield* client['harnessSettings:get']()
            const updated = yield* client['harnessSettings:update']({
              _tag: 'set-environment',
              instanceId: 'codex',
              environment: [{ name: 'OPENAI_API_KEY', sensitive: true, value: 'sk-rpc-secret' }],
            })
            yield* client['harnessSettings:refresh']()
            return { initial, updated, read: yield* client['harnessSettings:get']() }
          }),
        ),
      )
      expect(result.initial.instances).toEqual({})
      expect(result.updated.instances['codex']?.environment).toEqual([
        { name: 'OPENAI_API_KEY', sensitive: true, value: { redacted: true } },
      ])
      expect(result.read).toEqual(result.updated)
      expect(JSON.stringify(result)).not.toContain('sk-rpc-secret')
      expect(persistence.contents()).not.toContain('sk-rpc-secret')
      expect(refreshes()).toBe(1)
    } finally {
      await runtime.dispose()
    }
  })

  it('maps store failures to fixed typed errors', async () => {
    const { runtime } = fixture()
    try {
      const exit = await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* RpcTest.makeClient(HarnessSettingsRpcGroup)
            return yield* Effect.flip(
              client['harnessSettings:update']({
                _tag: 'set-environment',
                instanceId: 'codex',
                environment: [{ name: 'MISSING', sensitive: true, value: { redacted: true } }],
              }),
            )
          }),
        ),
      )
      expect(exit).toBeInstanceOf(HarnessSettingsRpcError)
      expect(exit).toMatchObject({ code: 'missing-secret' })
      const encoded = Schema.encodeUnknownSync(HarnessSettingsRpcError)(exit)
      expect(encoded).not.toHaveProperty('stack')
    } finally {
      await runtime.dispose()
    }
  })

  it('serves the maintenance contract as unavailable until S2 lands', async () => {
    const { runtime } = fixture()
    try {
      const error = await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* RpcTest.makeClient(HarnessMaintenanceRpcGroup)
            return yield* Effect.flip(client['harnessMaintenance:list']())
          }),
        ),
      )
      expect(error).toMatchObject({ _tag: 'HarnessMaintenanceRpcError', code: 'unavailable' })
    } finally {
      await runtime.dispose()
    }
  })
})
