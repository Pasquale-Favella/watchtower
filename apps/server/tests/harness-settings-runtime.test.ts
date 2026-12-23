import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { HarnessConnectionResolver } from '@watchtower/core/ports/harness-connections'
import { HarnessLaunchers } from '@watchtower/core/ports/harness-launchers'
import { HarnessMaintenance, type HarnessMaintenanceService } from '@watchtower/core/ports/harness-maintenance'
import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import { SecretCipher } from '@watchtower/core/ports/secret-cipher'
import {
  createDetectedHarnessConnectionCatalog,
  type HarnessConnectionCatalog,
  loadHarnessConnectionCatalog,
} from '@watchtower/infrastructure/agent-harnesses/connection-catalog'
import { HarnessSetupActivity } from '@watchtower/infrastructure/agent-harnesses/harness-auth/activity'
import { HarnessAuthService } from '@watchtower/infrastructure/agent-harnesses/harness-auth/service'
import { createHarnessSpawn, type ProbeResult } from '@watchtower/infrastructure/agent-harnesses/probe'
import { HarnessSnapshot } from '@watchtower/infrastructure/agent-harnesses/snapshot'
import { NodePlatformLive } from '@watchtower/infrastructure/platform/platform-live'
import { HarnessSettingsRpcGroup } from '@watchtower/shared/rpc/harness-settings'
import { lifecycleEventSchema } from '@watchtower/shared/rpc/lifecycle'
import type { CoachHarnessRow } from '@watchtower/shared/schemas/agents'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as Schema from 'effect/Schema'
import * as Sink from 'effect/Sink'
import * as Stream from 'effect/Stream'
import { describe, expect, it, vi } from 'vitest'

import { HarnessSettingsRefresh } from '../src/harness-settings-refresh.js'
import {
  harnessSettingsMemoryLayer,
  harnessSettingsMemoryPersistence,
  harnessSettingsStoreLayer,
} from '../src/harness-settings-store.js'
import { type MainRuntimeOptions, type MainRuntimeOverrides, makeMainRuntime } from '../src/main-runtime.js'
import { harnessSettingsHandlers } from '../src/rpc/harness-settings-handlers.js'
import { watchHarnessSettings } from '../src/workspace/harness-refresh.js'

const ready: ProbeResult = { status: 'ready', auth: { status: 'unknown' } }

function fixture(
  harnessSettings = harnessSettingsMemoryLayer(),
  options: Partial<MainRuntimeOptions> = {},
  overrides: MainRuntimeOverrides = {},
) {
  const probe = vi.fn(() => Effect.succeed(ready))
  const runtime = makeMainRuntime(
    {
      clientVersion: 'test',
      appPath: join(process.cwd(), 'not-an-app'),
      harnessSettings,
      onHarnessChange: () => {},
      ...options,
    },
    { readPath: () => '', probe, ...overrides },
  )
  return { runtime, probe }
}

const catalogResolver = Effect.fnUntraced(function* (catalog: HarnessConnectionCatalog) {
  const context = yield* Layer.build(
    HarnessConnectionResolver.layer(catalog.connections, { launchSettings: catalog.launchSettings }),
  )
  return Context.get(context, HarnessConnectionResolver)
})

describe('main-owned Harness Settings at runtime', () => {
  it('reports the unavailable ACP launcher on the configured instance', async () => {
    const { runtime } = fixture(
      harnessSettingsMemoryLayer(
        JSON.stringify({
          version: 2,
          instances: { localAgent: { driver: 'acp-registry', displayName: 'Local agent' } },
        }),
      ),
      { harnessLaunchers: HarnessLaunchers.unavailable },
    )
    try {
      const rows = await runtime.runPromise(Effect.flatMap(HarnessSnapshot, snapshot => snapshot.list()))
      expect(rows).toContainEqual(
        expect.objectContaining({
          instanceId: 'localAgent',
          driver: 'acp-registry',
          displayName: 'Local agent',
          status: 'error',
          message: 'ACP agents are not available in this build.',
        }),
      )
    } finally {
      await runtime.dispose()
    }
  })

  it('builds an ACP connection from the injected launcher and keeps its environment private', async () => {
    const launcher = vi.fn((input: Parameters<HarnessLaunchers['Service']['acpRegistry']>[0]) =>
      Effect.succeed({
        command: process.execPath,
        args: ['--version'],
        env: { ...input.environment, TEST_PROFILE: 'private-profile' },
        scrubEnv: ['PATH'],
        cwd: process.cwd(),
        version: '1.2.3',
      }),
    )
    const harnessLaunchers = Layer.succeed(HarnessLaunchers, {
      acpRegistry: launcher,
      antigravity: () => Effect.die('Antigravity should stay disabled'),
    })
    const { runtime } = fixture(
      harnessSettingsMemoryLayer(
        JSON.stringify({
          version: 2,
          instances: {
            localAgent: {
              driver: 'acp-registry',
              displayName: 'Local agent',
              environment: [{ name: 'TEST_SETTING', sensitive: false, value: 'local-setting' }],
            },
          },
        }),
      ),
      { harnessLaunchers },
    )
    try {
      await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const snapshot = yield* HarnessSnapshot
            const catalog = yield* loadHarnessConnectionCatalog(snapshot, process.execPath)
            const row = catalog.rows.find(row => row.instanceId === 'localAgent')
            expect(row).toMatchObject({ driver: 'acp-registry', driverId: 'acp', displayName: 'Local agent' })
            expect(JSON.stringify(catalog.rows)).not.toContain('private-profile')
            expect(launcher).toHaveBeenCalledExactlyOnceWith(
              expect.objectContaining({
                instanceId: 'localAgent',
                environment: { TEST_SETTING: 'local-setting' },
                secrets: {},
              }),
            )
            if (!row) throw new Error('ACP connection was missing')
            const resolver = yield* catalogResolver(catalog)
            const connection = yield* resolver.resolve(row.connectionId, 'acp')
            expect(connection.configuration).toEqual({ command: process.execPath, argsJson: '["--version"]' })
            expect(connection.runtime).toMatchObject({
              cwd: process.cwd(),
              environment: { TEST_SETTING: 'local-setting', TEST_PROFILE: 'private-profile' },
              scrubEnv: expect.arrayContaining(['PATH', 'OPENAI_API_KEY']),
            })
            const instance = yield* snapshot.get('localAgent')
            if (!instance) throw new Error('ACP instance was missing')
            expect(yield* snapshot.list()).toContainEqual(
              expect.objectContaining({ instanceId: 'localAgent', binaryPath: process.execPath }),
            )
            const spawn = createHarnessSpawn(instance.info, process.cwd())
            expect(spawn.env.PATH).toBeUndefined()
            expect(spawn.env.TEST_PROFILE).toBe('private-profile')
          }),
        ),
      )
    } finally {
      await runtime.dispose()
    }
  })

  it('isolates two Codex homes, preserves the default ID and rejects a removed connection', async () => {
    const directory = mkdtempSync(join(process.cwd(), '.harness-runtime-'))
    const binary = join(directory, process.platform === 'win32' ? 'codex.exe' : 'codex')
    writeFileSync(binary, Buffer.from([0x4d, 0x5a, 0x00, 0x00]), { mode: 0o700 })
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(123),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          stdin: Sink.drain,
          stdout: Stream.make(new TextEncoder().encode('codex-cli 1.2.3')),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          unref: Effect.succeed(Effect.void),
        }),
      ),
    )
    const platform = Layer.merge(NodePlatformLive, Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner))
    const { runtime } = fixture(undefined, {}, { platform, readPath: () => directory })
    const invalidateConnections = vi.fn()
    let published: readonly CoachHarnessRow[] = []
    try {
      await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const snapshot = yield* HarnessSnapshot
            const settings = yield* HarnessSettingsStore
            yield* watchHarnessSettings({
              settings,
              snapshot,
              invalidateConnections: Effect.sync(invalidateConnections),
              reInspectConnections: Effect.void,
              refreshPath: Effect.void,
              publish: rows => {
                published = rows
              },
            }).pipe(Effect.asVoid)
            const catalog = loadHarnessConnectionCatalog(snapshot, process.execPath)
            const before = yield* catalog
            const defaultId = 'harness-native-c0354449f3100ef7f08c51ec'
            expect(before.rows.find(row => row.instanceId === 'codex')?.connectionId).toBe(defaultId)
            yield* settings.apply({
              _tag: 'upsert',
              instanceId: 'codex',
              instance: { driver: 'codex', config: { homePath: join(directory, 'personal') } },
            })
            yield* settings.apply({
              _tag: 'create',
              instanceId: 'workCodex',
              instance: {
                driver: 'codex',
                displayName: 'Work Codex',
                environment: [
                  { name: 'CODEX_HOME', value: 'unused', sensitive: false },
                  { name: 'codex_home', value: 'unused', sensitive: false },
                ],
                config: { homePath: join(directory, 'work'), binaryPath: binary, launchArgs: ['--work'] },
              },
            })
            yield* Effect.promise(() =>
              vi.waitFor(() => {
                expect(published).toContainEqual(expect.objectContaining({ instanceId: 'workCodex' }))
                expect(invalidateConnections.mock.calls.length).toBeGreaterThanOrEqual(2)
              }),
            )
            const beforeRemoval = invalidateConnections.mock.calls.length
            const both = yield* catalog
            const rows = both.rows.filter(row => row.driver === 'codex')
            expect(rows).toHaveLength(2)
            const work = rows.find(row => row.instanceId === 'workCodex')
            expect(rows.find(row => row.instanceId === 'codex')?.connectionId).toBe(defaultId)
            if (!work) throw new Error('Work instance was missing')
            expect(work.connectionId).not.toBe(defaultId)
            expect(work.displayName).toBe('Work Codex')
            const resolver = yield* catalogResolver(both)
            const personal = yield* resolver.resolve(defaultId, 'codex-app-server')
            const resolved = yield* resolver.resolve(work.connectionId, 'codex-app-server')
            expect(personal.runtime?.environment.CODEX_HOME).toBe(join(directory, 'personal'))
            expect(resolved.runtime).toMatchObject({
              args: ['--work'],
              environment: { CODEX_HOME: join(directory, 'work') },
            })
            yield* settings.apply({ _tag: 'remove', instanceId: 'workCodex' })
            const stale = yield* resolver.resolve(work.connectionId, 'codex-app-server').pipe(Effect.flip)
            expect(stale.code).toBe('not-found')
            yield* Effect.promise(() =>
              vi.waitFor(() => {
                expect(published).not.toContainEqual(expect.objectContaining({ instanceId: 'workCodex' }))
                expect(invalidateConnections.mock.calls.length).toBeGreaterThanOrEqual(beforeRemoval + 2)
              }),
            )
            const after = yield* catalog
            expect(after.rows.filter(row => row.driver === 'codex').map(row => row.connectionId)).toEqual([defaultId])
            const freshResolver = yield* catalogResolver(after)
            const missing = yield* freshResolver.resolve(work.connectionId, 'codex-app-server').pipe(Effect.flip)
            expect(missing).toMatchObject({ code: 'not-found', message: 'Harness connection is not available.' })
          }),
        ),
      )
    } finally {
      await runtime.dispose()
      unlinkSync(binary)
      rmdirSync(directory)
    }
  })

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
            yield* Effect.promise(() =>
              vi.waitFor(() => expect(published.at(-1)).toMatchObject([{ displayName: 'Custom name' }])),
            )
            yield* settings.apply({ _tag: 'set-enabled', instanceId: 'gemini', enabled: false })
            yield* Effect.promise(() =>
              vi.waitFor(() => expect(published.at(-1)).toMatchObject([{ kind: 'gemini', status: 'disabled' }])),
            )
            expect(invalidated).toHaveBeenCalledTimes(6)
            expect(probe).toHaveBeenCalledTimes(2)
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

  it('runs the full refresh after an account change, once the instance accepts sessions again', async () => {
    const agent = `require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method } = JSON.parse(line)
      const result = method === 'initialize' ? { protocolVersion: 1, agentCapabilities: { auth: { logout: {} } } } : {}
      if (id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })`
    const { runtime } = fixture(
      harnessSettingsMemoryLayer(
        JSON.stringify({
          version: 2,
          instances: { localAgent: { driver: 'acp-registry', displayName: 'Local agent' } },
        }),
      ),
      {
        harnessLaunchers: Layer.succeed(HarnessLaunchers, {
          acpRegistry: () => Effect.succeed({ command: process.execPath, args: ['-e', agent], env: {} }),
          antigravity: () => Effect.die('Antigravity should stay disabled'),
        }),
      },
    )
    try {
      const accepted = await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const activity = yield* HarnessSetupActivity
            const refreshed = yield* Deferred.make<boolean>()
            yield* (yield* HarnessSettingsRefresh).install(
              Effect.suspend(() => {
                const release = activity.acquireAuth('localAgent')
                release?.()
                return Deferred.succeed(refreshed, release !== undefined)
              }).pipe(Effect.asVoid),
            )
            yield* (yield* HarnessAuthService).logout('localAgent')
            return yield* Deferred.await(refreshed)
          }),
        ),
      )
      expect(accepted).toBe(true)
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
