import { join } from 'node:path'

import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as Schema from 'effect/Schema'
import { describe, expect, it, vi } from 'vitest'

import { HarnessConnectionResolver } from '../src/core/ports/harness-connections.js'
import { HarnessMaintenance, type HarnessMaintenanceService } from '../src/core/ports/harness-maintenance.js'
import { HarnessSettingsStore } from '../src/core/ports/harness-settings.js'
import { SecretCipher } from '../src/core/ports/secret-cipher.js'
import { createDetectedHarnessConnectionCatalog } from '../src/infrastructure/agent-harnesses/connection-catalog.js'
import { createHarnessSpawn, type ProbeResult } from '../src/infrastructure/agent-harnesses/probe.js'
import { HarnessSnapshot } from '../src/infrastructure/agent-harnesses/snapshot.js'
import {
  harnessSettingsMemoryLayer,
  harnessSettingsMemoryPersistence,
  harnessSettingsStoreLayer,
} from '../src/platform/electron/main/harness-settings-store.js'
import { makeMainRuntime } from '../src/platform/electron/main/main-runtime.js'
import { harnessSettingsHandlers } from '../src/platform/electron/main/rpc/harness-settings-handlers.js'
import { watchHarnessSettings } from '../src/platform/electron/main/workspace/harness-refresh.js'
import { HarnessSettingsRpcGroup } from '../src/shared/rpc/harness-settings.js'
import { lifecycleEventSchema } from '../src/shared/rpc/lifecycle.js'
import type { CoachHarnessRow } from '../src/shared/schemas/agents.js'

const ready: ProbeResult = { status: 'ready', auth: { status: 'unknown' } }

function fixture(harnessSettings = harnessSettingsMemoryLayer()) {
  const probe = vi.fn(() => Effect.succeed(ready))
  const runtime = makeMainRuntime(
    {
      clientVersion: 'test',
      appPath: join(process.cwd(), 'not-an-app'),
      harnessSettings,
      onHarnessChange: () => {},
    },
    { readPath: () => '', probe },
  )
  return { runtime, probe }
}

describe('main-owned Harness Settings at runtime', () => {
  it('sends a new secret on the write request and redacts replies and lifecycle publications', async () => {
    const secret = 'sensitive-test-value'
    const encrypt = vi.fn(() => Effect.succeed('Y2lwaGVydGV4dA=='))
    const persistence = harnessSettingsMemoryPersistence()
    const onChange = vi.fn(settings =>
      Schema.encodeSync(lifecycleEventSchema)({ _tag: 'HarnessSettingsChanged', settings }),
    )
    const store = harnessSettingsStoreLayer({ persistence, onChange }).pipe(
      Layer.provide(
        Layer.succeed(SecretCipher, {
          isAvailable: Effect.succeed(true),
          encrypt,
          decrypt: () => Effect.succeed(secret),
        }),
      ),
    )
    const { runtime } = fixture(store)
    try {
      const { written, read } = await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* RpcTest.makeClient(HarnessSettingsRpcGroup)
            const written = yield* client['harnessSettings:update']({
              _tag: 'set-environment',
              instanceId: 'gemini',
              environment: [
                { name: 'PRIVATE_VAR', sensitive: true, value: secret },
                { name: 'PLAIN_VAR', sensitive: false, value: 'visible' },
              ],
            })
            return { written, read: yield* client['harnessSettings:get']() }
          }).pipe(Effect.provide(harnessSettingsHandlers())),
        ),
      )
      expect(encrypt).toHaveBeenCalledExactlyOnceWith(secret)
      expect(persistence.contents()).toContain('Y2lwaGVydGV4dA==')
      expect(persistence.contents()).not.toContain(secret)
      expect(written.instances['gemini']?.environment).toEqual([
        { name: 'PRIVATE_VAR', sensitive: true, value: { redacted: true } },
        { name: 'PLAIN_VAR', sensitive: false, value: 'visible' },
      ])
      expect(read).toEqual(written)
      expect(onChange).toHaveReturnedWith({ _tag: 'HarnessSettingsChanged', settings: written })
    } finally {
      await runtime.dispose()
    }
  })

  it('invalidates optional maintenance after refreshing detection and before re-inspection', async () => {
    const phases: string[] = []
    const snapshot = HarnessSnapshot.of({
      list: () => Effect.succeed([]),
      current: () => Effect.succeed([]),
      get: () => Effect.succeed(undefined),
      refresh: () =>
        Effect.sync(() => {
          phases.push('refresh')
          return []
        }),
      reportAuth: () => Effect.void,
      start: () => Effect.void,
      shutdown: () => Effect.void,
    })
    const maintenance: HarnessMaintenanceService & { readonly invalidate: () => Effect.Effect<void> } = {
      list: Effect.succeed([]),
      check: () => Effect.succeed([]),
      update: () => Effect.die('Unexpected update'),
      invalidate: () =>
        Effect.sync(() => {
          phases.push('maintenance')
        }),
    }
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const settings = yield* HarnessSettingsStore
          const refresh = yield* watchHarnessSettings({
            settings,
            snapshot,
            invalidateConnections: Effect.void,
            reInspectConnections: Effect.sync(() => {
              phases.push('inspect')
            }),
            refreshPath: Effect.void,
            publish: () => {},
          })
          yield* refresh
        }),
      ).pipe(Effect.provide(harnessSettingsMemoryLayer()), Effect.provideService(HarnessMaintenance, maintenance)),
    )
    expect(phases).toEqual(['refresh', 'maintenance', 'inspect'])
  })

  it('resolves overrides, launch args, environment and custom slugs through the detected connection', async () => {
    const { runtime } = fixture()
    try {
      await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const settings = yield* HarnessSettingsStore
            const snapshot = yield* HarnessSnapshot
            yield* settings.apply({
              _tag: 'set-runtime',
              instanceId: 'gemini',
              binaryPath: process.execPath,
              launchArgs: ['--test-setting'],
            })
            yield* settings.apply({
              _tag: 'set-environment',
              instanceId: 'gemini',
              environment: [{ name: 'GEMINI_API_KEY', sensitive: false, value: 'test-override' }],
            })
            const instance = yield* snapshot.get('gemini')
            if (!instance) throw new Error('Gemini override should be detected')
            const catalog = createDetectedHarnessConnectionCatalog({
              instances: [instance],
              runtimeExecutable: process.execPath,
            })
            const id = catalog.rows[0]?.connectionId
            if (!id) throw new Error('Gemini override should be offered')
            const context = yield* Layer.build(
              HarnessConnectionResolver.layer(catalog.connections, { launchSettings: catalog.launchSettings }),
            )
            const resolver = Context.get(context, HarnessConnectionResolver)
            yield* settings.apply({
              _tag: 'set-custom-models',
              instanceId: 'gemini',
              customModels: [{ slug: 'custom/model' }],
            })
            const resolved = yield* resolver.resolve(id, 'acp')
            expect(resolved.configuration?.command).toBe(process.execPath)
            expect(resolved.runtime).toMatchObject({
              args: ['--test-setting'],
              environment: { GEMINI_API_KEY: 'test-override' },
              customModelIds: ['custom/model'],
            })
            const descriptor = createHarnessSpawn(
              instance.info,
              process.cwd(),
              process.platform,
              resolved.runtime?.environment,
            )
            expect(descriptor.command).toBe(process.execPath)
            expect(descriptor.args.at(-1)).toBe('--test-setting')
            expect(descriptor.env.GEMINI_API_KEY).toBe('test-override')
            expect(catalog.rows).toMatchObject([{ capabilities: 'unknown' }])
            expect(JSON.stringify(catalog.rows)).not.toContain('test-override')
            yield* settings.apply({ _tag: 'set-enabled', instanceId: 'gemini', enabled: false })
            const stale = yield* resolver.resolve(id, 'acp').pipe(Effect.flip)
            expect(stale).toMatchObject({
              code: 'not-found',
              message: 'Harness settings changed. Refresh and try again.',
            })
          }),
        ),
      )
    } finally {
      await runtime.dispose()
    }
  })

  it('re-detects on relevant changes with unchanged PATH and skips a disabled Harness', async () => {
    const { runtime, probe } = fixture()
    const published: CoachHarnessRow[][] = []
    const invalidated = vi.fn()
    const pathRefreshed = vi.fn()
    const inspected = vi.fn()
    try {
      await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const settings = yield* HarnessSettingsStore
            const snapshot = yield* HarnessSnapshot
            yield* settings.apply({
              _tag: 'set-runtime',
              instanceId: 'gemini',
              binaryPath: process.execPath,
              launchArgs: [],
            })
            const refresh = yield* watchHarnessSettings({
              settings,
              snapshot,
              invalidateConnections: Effect.sync(invalidated),
              reInspectConnections: Effect.sync(inspected),
              refreshPath: Effect.sync(pathRefreshed),
              publish: rows => published.push(rows),
            })
            yield* refresh
            expect(probe).toHaveBeenCalledOnce()
            expect(pathRefreshed).toHaveBeenCalledOnce()
            expect(inspected).toHaveBeenCalledOnce()
            yield* settings.apply({
              _tag: 'set-identity',
              instanceId: 'gemini',
              displayName: 'Custom name',
              accentColor: null,
            })
            yield* settings.apply({ _tag: 'set-enabled', instanceId: 'gemini', enabled: false })
            yield* Effect.promise(() =>
              vi.waitFor(() => expect(published.at(-1)).toMatchObject([{ kind: 'gemini', status: 'disabled' }])),
            )
            expect(invalidated).toHaveBeenCalledTimes(4)
            expect(probe).toHaveBeenCalledOnce()
            const disabled = yield* snapshot.get('gemini')
            if (!disabled) throw new Error('Disabled Harness should still have a row')
            expect(
              createDetectedHarnessConnectionCatalog({ instances: [disabled], runtimeExecutable: process.execPath })
                .rows,
            ).toEqual([])
          }),
        ),
      )
    } finally {
      await runtime.dispose()
    }
  })

  it('leaves an undecryptable Harness unavailable before probing', async () => {
    const { runtime, probe } = fixture(
      harnessSettingsMemoryLayer(
        JSON.stringify({
          harnesses: {
            gemini: {
              binaryPath: process.execPath,
              environment: [{ name: 'GEMINI_API_KEY', sensitive: true, value: { encrypted: 'ZmFrZQ==' } }],
            },
          },
        }),
      ),
    )
    try {
      const { rows, instance } = await runtime.runPromise(
        Effect.gen(function* () {
          const snapshot = yield* HarnessSnapshot
          const rows = yield* snapshot.list()
          const instance = yield* snapshot.get('gemini')
          return { rows, instance }
        }),
      )
      expect(rows).toMatchObject([
        { kind: 'gemini', status: 'error', message: 'The configured Harness environment could not be decrypted.' },
      ])
      expect(probe).not.toHaveBeenCalled()
      expect(JSON.stringify(rows)).not.toContain('ZmFrZQ==')
      if (!instance) throw new Error('The failing Harness should still have a row')
      expect(
        createDetectedHarnessConnectionCatalog({ instances: [instance], runtimeExecutable: process.execPath }).rows,
      ).toEqual([])
    } finally {
      await runtime.dispose()
    }
  })
})
