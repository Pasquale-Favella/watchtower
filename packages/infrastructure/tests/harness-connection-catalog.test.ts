import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import * as ConfigProvider from 'effect/ConfigProvider'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'
import * as Sink from 'effect/Sink'
import * as Stream from 'effect/Stream'
import { describe, expect, it } from 'vitest'

import {
  createDetectedHarnessConnectionCatalog,
  type HarnessConnectionCatalogOptions,
  loadDetectedHarnessConnections,
} from '../src/agent-harnesses/connection-catalog.js'
import type { HarnessInfo } from '../src/agent-harnesses/detect.js'
import type { HarnessSpec } from '../src/agent-harnesses/harnesses/types.js'
import {
  discoverNativeHarnessExecutables,
  type ValidatedNativeHarnessExecutable,
} from '../src/agent-harnesses/native-executables.js'
import {
  type HarnessInstance,
  HarnessProbe,
  HarnessSnapshot,
  harnessSnapshotLayer,
} from '../src/agent-harnesses/snapshot.js'
import { OperationalLog } from '../src/logging/operational-log.js'

const nativeProbeLayer = (output = 'codex-cli 0.165.0', exitCode = 0) =>
  Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(() =>
      Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(123),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          stdin: Sink.drain,
          stdout: Stream.make(new TextEncoder().encode(output)),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          unref: Effect.succeed(Effect.void),
        }),
      ),
    ),
  )

const validatedExecutables = (path: string, output?: string, exitCode?: number) =>
  Effect.runPromise(
    discoverNativeHarnessExecutables({
      platform: 'win32',
      commandExists: () => path,
      resolveNativeExecutable: path => path,
    }).pipe(Effect.provide(nativeProbeLayer(output, exitCode))),
  )

const spec = (overrides: Partial<HarnessSpec> = {}): HarnessSpec => ({
  kind: 'fixture',
  displayName: 'Fixture Agent',
  commands: ['fixture-acp'],
  scrubEnv: ['FIXTURE_TOKEN'],
  preference: 1,
  adapter: { kind: 'acp', acpConfig: { name: 'fixture', command: 'fixture-acp', args: ['--stdio'] } },
  ...overrides,
})

const instance = (overrides: Partial<HarnessInfo> = {}, instanceId = 'fixture:one'): HarnessInstance => {
  const info: HarnessInfo = {
    instanceId,
    name: 'fixture',
    kind: 'fixture',
    displayName: 'Fixture Agent',
    bin: 'C:/tools/fixture-acp.exe',
    scrubEnv: ['FIXTURE_TOKEN'],
    ...overrides,
  }
  return { instanceId, info, status: 'ready', auth: { status: 'unknown' } }
}

const catalog = (instances: readonly HarnessInstance[], extra: Partial<HarnessConnectionCatalogOptions> = {}) =>
  createDetectedHarnessConnectionCatalog({
    instances,
    runtimeExecutable: 'C:/app/electron.exe',
    specs: [spec()],
    ...extra,
  })

describe('detected Harness connection catalog', () => {
  it('uses the resolved PATH executable and spec arguments, with no invented identity or capabilities', () => {
    const result = catalog([instance()])

    expect(result.connections).toEqual([
      {
        id: expect.stringMatching(/^harness-acp-[a-f0-9]{24}$/),
        driverId: 'acp',
        command: 'C:/tools/fixture-acp.exe',
        args: ['--stdio'],
      },
    ])
    expect(result.rows).toEqual([
      {
        connectionId: result.connections[0]?.id,
        label: 'Fixture Agent',
        displayName: 'Fixture Agent',
        instanceId: 'fixture:one',
        driver: 'fixture',
        harnessKind: 'fixture',
        driverId: 'acp',
        provenance: 'path',
        availability: 'available',
        capabilities: 'unknown',
      },
    ])
  })

  it('launches a bundled ACP entry through the injected Electron runtime with exact argument order', () => {
    const result = catalog(
      [
        instance({
          bin: '/app/node_modules/@scope/fixture/bin/server.js',
          bundledEntry: '/app/node_modules/@scope/fixture/bin/server.js',
        }),
      ],
      { specs: [spec({ bundled: { package: '@scope/fixture-acp', bin: 'fixture-acp' } })] },
    )

    expect(result.connections[0]).toMatchObject({
      driverId: 'acp',
      command: 'C:/app/electron.exe',
      args: ['/app/node_modules/@scope/fixture/bin/server.js', '--stdio'],
      nodeRuntime: 'electron',
    })
    expect(result.rows[0]).toMatchObject({ provenance: 'bundled' })
  })

  it('preserves bundled session identity across restarts, app updates and install-directory moves', () => {
    const bundledSpecs = [spec({ bundled: { package: '@scope/fixture-acp', bin: 'fixture-acp' } })]
    const before = catalog([instance({ bin: 'C:/app/v1/server.js', bundledEntry: 'C:/app/v1/server.js' })], {
      specs: bundledSpecs,
    })
    const restarted = catalog([instance({ bin: 'C:/app/v1/server.js', bundledEntry: 'C:/app/v1/server.js' })], {
      specs: bundledSpecs,
    })
    const updated = catalog([instance({ bin: 'D:/app/v2/server.js', bundledEntry: 'D:/app/v2/server.js' })], {
      specs: bundledSpecs,
      runtimeExecutable: 'D:/app/v2/electron.exe',
    })

    expect(restarted.connections[0]?.id).toBe(before.connections[0]?.id)
    expect(updated.connections[0]?.id).toBe(before.connections[0]?.id)
    expect(updated.connections[0]).toMatchObject({
      command: 'D:/app/v2/electron.exe',
      args: ['D:/app/v2/server.js', '--stdio'],
    })
  })

  it('rejects duplicate managed identities rather than making resolution depend on inventory order', () => {
    const duplicates = [instance(), instance({ displayName: 'Alias' })]
    for (const inventory of [duplicates, [...duplicates].reverse()]) {
      expect(() => catalog(inventory)).toThrow('Harness connection catalog contains duplicate IDs.')
    }
  })

  it('keeps PATH executable changes and PATH-to-bundled provenance changes distinct', () => {
    const path = catalog([instance()])
    const moved = catalog([instance({ bin: 'D:/tools/fixture-acp.exe' })])
    const bundled = catalog([instance({ bundledEntry: 'C:/app/server.js' })], {
      specs: [spec({ bundled: { package: '@scope/fixture-acp', bin: 'fixture-acp' } })],
    })

    expect(new Set([path.connections[0]?.id, moved.connections[0]?.id, bundled.connections[0]?.id]).size).toBe(3)
    expect(catalog([instance()]).connections[0]?.id).toBe(path.connections[0]?.id)
  })

  it.each(['fixture', 'claude'])('keeps the detected %s connection ID for a realpath-equivalent override', kind => {
    const root = mkdtempSync(join(process.cwd(), '.harness-identity-'))
    try {
      const pathDirectory = join(root, 'path')
      const aliasDirectory = join(root, 'alias')
      mkdirSync(pathDirectory)
      symlinkSync(pathDirectory, aliasDirectory, 'junction')
      const detected = join(pathDirectory, 'agent.exe')
      const override = join(aliasDirectory, 'agent.exe')
      const distinct = join(root, 'other.exe')
      writeFileSync(detected, '')
      writeFileSync(distinct, '')
      const build = (binaryOverride?: string) =>
        catalog([instance({ kind, bin: binaryOverride ?? detected, binaryOverride }, kind)], {
          specs: [spec({ kind })],
          commandExists: () => detected,
        })

      const id = build().connections[0]?.id
      expect(id).toEqual(expect.any(String))
      expect(build(override).connections[0]?.id).toBe(id)
      expect(build(distinct).connections[0]?.id).not.toBe(id)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps same-kind installations with distinct identity and executable paths separate', () => {
    const result = catalog([
      instance({ bin: '/one/fixture-acp' }, 'fixture:one'),
      instance({ bin: '/one/fixture-acp' }, 'fixture:two'),
      instance({ bin: '/two/fixture-acp' }, 'fixture:three'),
    ])

    expect(result.connections).toHaveLength(3)
    expect(new Set(result.connections.map(connection => connection.id)).size).toBe(3)
    expect(
      result.connections.filter(connection => connection.driverId === 'acp').map(connection => connection.command),
    ).toEqual(['/one/fixture-acp', '/one/fixture-acp', '/two/fixture-acp'])
  })

  it('keeps a bundled Codex ACP wrapper identified as ACP without claiming native Codex support', () => {
    const result = createDetectedHarnessConnectionCatalog({
      instances: [
        instance(
          {
            kind: 'codex',
            name: 'codex-acp',
            bin: '/app/node_modules/codex-acp.js',
            bundledEntry: '/app/node_modules/codex-acp.js',
          },
          'codex:bundled',
        ),
      ],
      runtimeExecutable: '/app/electron',
      specs: [
        spec({
          kind: 'codex',
          displayName: 'Codex',
          bundled: { package: '@agentclientprotocol/codex-acp', bin: 'codex-acp' },
        }),
      ],
    })

    expect(result.connections).toMatchObject([
      {
        driverId: 'acp',
        command: '/app/electron',
        args: ['/app/node_modules/codex-acp.js', '--stdio'],
        nodeRuntime: 'electron',
      },
    ])
    expect(result.rows[0]).toMatchObject({ driverId: 'acp', harnessKind: 'codex', capabilities: 'unknown' })
  })

  it('offers Codex and Claude Code once, natively, and keeps their ACP adapters only as a fallback', async () => {
    const instances = [
      instance(
        {
          kind: 'codex',
          name: 'codex-acp',
          displayName: 'Codex',
          bin: '/app/codex-acp.js',
          bundledEntry: '/app/codex-acp.js',
        },
        'codex',
      ),
      instance(
        { kind: 'claude', name: 'claude', displayName: 'Claude Code', bin: '/app/acp.js', bundledEntry: '/app/acp.js' },
        'claude',
      ),
    ]
    const specs = [
      spec({ kind: 'codex', bundled: { package: '@agentclientprotocol/codex-acp', bin: 'codex-acp' } }),
      spec({ kind: 'claude', bundled: { package: '@agentclientprotocol/claude-agent-acp', bin: 'claude-agent-acp' } }),
    ]
    const preferred = createDetectedHarnessConnectionCatalog({
      instances,
      runtimeExecutable: '/app/electron',
      specs,
      nativeExecutables: await validatedExecutables('C:\\tools\\codex.exe'),
    })
    expect(preferred.rows.map(row => [row.harnessKind, row.driverId, row.label])).toEqual([
      ['codex', 'codex-app-server', 'Codex'],
      ['claude', 'claude-agent-sdk', 'Claude Code'],
    ])

    const fallback = createDetectedHarnessConnectionCatalog({ instances, runtimeExecutable: '/app/electron', specs })
    expect(fallback.rows.map(row => [row.harnessKind, row.driverId])).toEqual([
      ['codex', 'acp'],
      ['claude', 'claude-agent-sdk'],
    ])
  })

  it('adds native drivers only from validated discovery evidence, never from ACP detection or Claude PATH presence', async () => {
    const nativeExecutables = await validatedExecutables('C:\\tools\\codex.exe')
    const result = catalog([], { nativeExecutables })
    expect(result.connections).toEqual([
      expect.objectContaining({ driverId: 'codex-app-server', command: 'C:\\tools\\codex.exe' }),
    ])
    expect(result.rows).toMatchObject([
      { driverId: 'codex-app-server', capabilities: 'unknown', provenance: 'native-discovery' },
    ])
    expect(
      catalog([], { nativeExecutables: await validatedExecutables('C:\\tools\\codex.exe', 'codex-cli 0.165.0', 1) })
        .rows,
    ).toEqual([])
  })

  it('ignores unvalidated executable claims even when a caller bypasses the static evidence type', () => {
    const nativeExecutables = [
      {
        instanceId: 'codex:path',
        harnessKind: 'codex',
        driverId: 'codex-app-server',
        displayName: 'Codex',
        validatedExecutable: 'C:\\tools\\codex.exe',
      },
    ] as unknown as ValidatedNativeHarnessExecutable[]
    expect(catalog([], { nativeExecutables }).connections).toEqual([])
  })

  it('keeps native session connection identity when a validated binary moves or updates', async () => {
    const before = catalog([], { nativeExecutables: await validatedExecutables('C:\\tools\\v1\\codex.exe') })
    const after = catalog([], {
      nativeExecutables: await validatedExecutables('D:\\tools\\v2\\codex.exe', 'codex-cli 0.166.0'),
    })
    expect(after.connections[0]?.id).toBe(before.connections[0]?.id)
    expect(after.connections[0]).toMatchObject({ command: 'D:\\tools\\v2\\codex.exe' })
  })

  it('uses a distinct native ID for an override and excludes disabled Codex', async () => {
    const commandExists = () => {
      throw new Error('PATH lookup failed')
    }
    const loadOverride = (binaryOverride: string) =>
      Effect.runPromise(
        discoverNativeHarnessExecutables({ platform: 'win32', binaryOverride, commandExists }).pipe(
          Effect.provide(nativeProbeLayer()),
        ),
      )
    const first = await loadOverride('C:\\tools\\codex.exe')
    const second = await loadOverride('C:\\other\\codex.exe')
    expect(first).toHaveLength(1)
    expect(second).toHaveLength(1)
    const one = catalog([], { nativeExecutables: first })
    const two = catalog([], { nativeExecutables: second })
    expect(one.connections[0]?.id).not.toBe(two.connections[0]?.id)
    expect(one.connections[0]?.id).toBe(catalog([], { nativeExecutables: first }).connections[0]?.id)
    expect(
      catalog([instance({ kind: 'codex', unavailable: { status: 'disabled', message: 'Disabled' } }, 'codex')], {
        nativeExecutables: first,
      }).connections,
    ).toEqual([])
  })

  it('accepts a validated Codex override that retains the managed PATH connection ID', async () => {
    const path = 'C:\\tools\\codex.exe'
    const binaryOverride = 'C:\\alias\\codex.exe'
    const nativeExecutables = await Effect.runPromise(
      discoverNativeHarnessExecutables({
        platform: 'win32',
        commandExists: () => path,
        resolveNativeExecutable: candidate => candidate,
        realpath: () => path,
        binaryOverride,
      }).pipe(Effect.provide(nativeProbeLayer())),
    )
    const before = catalog([], { nativeExecutables: await validatedExecutables(path) })
    const after = catalog([instance({ kind: 'codex', binaryOverride }, 'codex')], { nativeExecutables })
    expect(after.connections).toMatchObject([{ id: before.connections[0]?.id, command: binaryOverride }])
    expect(
      catalog([instance({ kind: 'codex', binaryOverride: 'C:\\other\\codex.exe' }, 'codex')], { nativeExecutables })
        .connections,
    ).toEqual([])
  })

  it('ignores detected harnesses without a trusted ACP adapter', () => {
    const result = createDetectedHarnessConnectionCatalog({
      instances: [instance({ kind: 'native-codex', name: 'codex', bin: '/usr/bin/codex' }, 'native-codex')],
      runtimeExecutable: '/app/electron',
      specs: [
        spec({
          kind: 'native-codex',
          adapter: { kind: 'direct', spawn: { command: () => 'codex', outputContract: 'jsonl' } },
        }),
      ],
    })

    expect(result.connections).toEqual([])
    expect(result.rows).toEqual([])
  })

  it('ignores records whose kind has no trusted registry spec', () => {
    expect(catalog([instance({ kind: 'unknown' })]).connections).toEqual([])
  })

  it('loads connections lazily, preferring validated native Codex, and keeps identity after refresh and binary moves', async () => {
    let nativeLookups = 0
    let nativePath = 'C:\\tools\\v1\\codex.exe'
    const nativeDiscovery = {
      platform: 'win32' as const,
      commandExists: () => {
        nativeLookups += 1
        return nativePath
      },
      resolveNativeExecutable: (path: string) => path,
    }
    let detected = [
      instance({ kind: 'codex', bin: 'C:/app/v1/codex-acp.js', bundledEntry: 'C:/app/v1/codex-acp.js' }, 'codex').info,
    ]
    const layer = harnessSnapshotLayer({ detect: async () => detected, onChange: () => {}, readPath: () => '' }).pipe(
      Layer.provide(
        Layer.mergeAll(
          OperationalLog.layer,
          Layer.succeed(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({})),
          HarnessProbe.layerWithProbe(() => Effect.never),
        ),
      ),
    )
    const { before, after } = await Effect.runPromise(
      Effect.gen(function* () {
        const snapshot = yield* HarnessSnapshot
        const load = loadDetectedHarnessConnections(snapshot, 'C:/app/electron.exe', nativeDiscovery)
        expect(nativeLookups).toBe(0)
        const before = yield* load
        yield* Effect.yieldNow
        detected = [
          instance({ kind: 'codex', bin: 'C:/app/v2/codex-acp.js', bundledEntry: 'C:/app/v2/codex-acp.js' }, 'codex')
            .info,
        ]
        yield* snapshot.refresh()
        nativePath = 'D:\\tools\\v2\\codex.exe'
        const after = yield* loadDetectedHarnessConnections(snapshot, 'C:/app/electron.exe', nativeDiscovery)
        return { before, after }
      }).pipe(Effect.provide(Layer.merge(layer, nativeProbeLayer()))),
    )

    // The validated native binary replaces Codex's ACP wrapper; its identity survives a move.
    expect(before).toMatchObject([{ driverId: 'codex-app-server', command: 'C:\\tools\\v1\\codex.exe' }])
    expect(after).toMatchObject([{ driverId: 'codex-app-server', command: 'D:\\tools\\v2\\codex.exe' }])
    expect(after[0]?.id).toBe(before[0]?.id)
    expect(nativeLookups).toBe(2)
    expect(Object.isFrozen(after)).toBe(true)
  })

  it('hands a resolved launch’s session preparation to the connection without running it', async () => {
    let prepared = 0
    const prepareSession = Effect.sync(() => {
      prepared += 1
      return { TMPDIR: '/private/session-' + prepared }
    })
    const result = catalog(
      [
        instance(
          {
            instanceId: 'antigravity',
            kind: 'antigravity',
            resolvedLaunch: {
              command: 'C:/tools/agy.exe',
              args: ['acp'],
              env: {},
              prepareSession,
              sessionNeedsAccount: true,
            },
          },
          'antigravity',
        ),
      ],
      { specs: [] },
    )
    const [connection] = result.connections
    const runtime = await Effect.runPromise(result.launchSettings!.get(connection!.id)!)
    expect(prepared).toBe(0)
    expect(runtime.prepareEnvironment).toBe(prepareSession)
    expect(runtime.sessionNeedsAccount).toBe(true)
  })

  it('freezes catalog collections and arguments', () => {
    const result = catalog([instance()])

    expect(Object.isFrozen(result.connections)).toBe(true)
    expect(Object.isFrozen(result.connections[0])).toBe(true)
    const acpConnection = result.connections.find(connection => connection.driverId === 'acp')
    expect(acpConnection?.driverId).toBe('acp')
    if (acpConnection?.driverId === 'acp') expect(Object.isFrozen(acpConnection.args)).toBe(true)
    expect(Object.isFrozen(result.rows)).toBe(true)
  })
})
