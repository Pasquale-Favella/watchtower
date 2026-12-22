import {
  HarnessInstallationGate,
  HarnessMaintenance,
  HarnessMaintenanceError,
} from '@watchtower/core/ports/harness-maintenance'
import { HarnessMaintenanceEvents } from '@watchtower/core/ports/harness-maintenance-events'
import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import {
  CommandError,
  type CommandHandle,
  type CommandRun,
  makeRecordingCommandRunner,
} from '@watchtower/core/ports/process'
import { SecretCipher } from '@watchtower/core/ports/secret-cipher'
import codexSpec from '@watchtower/infrastructure/agent-harnesses/harnesses/codex'
import type { HarnessSpec } from '@watchtower/infrastructure/agent-harnesses/harnesses/types'
import {
  harnessInstallationGateLayer,
  makeHarnessInstallationGate,
} from '@watchtower/infrastructure/agent-harnesses/maintenance/installation-gate'
import {
  harnessMaintenanceLayer,
  UPDATE_MESSAGES,
} from '@watchtower/infrastructure/agent-harnesses/maintenance/service'
import { HarnessMaintenanceRpcGroup } from '@watchtower/shared/rpc/harness-maintenance'
import type { HarnessMaintenanceRow, HarnessMaintenanceRows } from '@watchtower/shared/schemas/harness-maintenance'
import type { HarnessKind } from '@watchtower/shared/schemas/harness-settings'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as HttpClient from 'effect/http/HttpClient'
import * as HttpClientResponse from 'effect/http/HttpClientResponse'
import * as Layer from 'effect/Layer'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as Stream from 'effect/Stream'
import * as TestClock from 'effect/testing/TestClock'
import { describe, expect, it } from 'vitest'

import { harnessSettingsMemoryPersistence, harnessSettingsStoreLayer } from '../src/harness-settings-store.js'
import { harnessMaintenanceHandlers } from '../src/rpc/harness-maintenance-handlers.js'

const spec = (kind: string, commands: string[], maintenance: HarnessSpec['maintenance']): HarnessSpec => ({
  kind,
  displayName: kind,
  commands,
  scrubEnv: [],
  maintenance,
  adapter: { kind: 'acp', acpConfig: { name: kind, command: commands[0] ?? kind } },
})

const specs = [
  spec('codex', ['codex-acp'], { binary: 'codex', npmPackage: '@openai/codex' }),
  spec('gemini', ['gemini'], { npmPackage: '@google/gemini-cli' }),
]

interface FakeRun {
  readonly stdout?: string | readonly string[]
  readonly stderr?: string | readonly string[]
  readonly all?: CommandHandle['all']
  readonly exit: Effect.Effect<number>
}

const encoder = new TextEncoder()
const chunks = (text: FakeRun['stdout']) =>
  Stream.fromIterable(
    typeof text === 'string' ? [encoder.encode(text)] : (text ?? []).map(value => encoder.encode(value)),
  )

function world(
  host: NonNullable<Parameters<typeof harnessMaintenanceLayer>[0]>['host'] = {},
  harnesses: readonly HarnessSpec[] = specs,
  cipher: Layer.Layer<SecretCipher> = SecretCipher.unavailable,
) {
  const state = {
    which: { codex: '/usr/local/bin/codex', gemini: '/usr/local/bin/gemini' } as Record<string, string>,
    versions: { '/usr/local/bin/codex': 'codex-cli 1.0.0', '/usr/local/bin/gemini': '0.5.0' } as Record<string, string>,
    outdated: {
      '@openai/codex': '{"@openai/codex":{"current":"1.0.0","latest":"1.1.0"}}',
      '@google/gemini-cli': '{"@google/gemini-cli":{"current":"0.5.0","latest":"0.6.0"}}',
    } as Record<string, string>,
    onStart: ((): FakeRun => ({ exit: Effect.succeed(0) })) as (command: string, args: readonly string[]) => FakeRun,
    onProbe: undefined as ((...args: Parameters<CommandRun>) => ReturnType<CommandRun> | undefined) | undefined,
    startError: undefined as CommandError | undefined,
    onPublish: (() => Effect.void) as (rows: HarnessMaintenanceRows) => Effect.Effect<void>,
    onRefresh: Effect.void,
    published: [] as HarnessMaintenanceRows[],
    updated: [] as string[],
    /** Body of every HTTP answer, and the requests made. */
    release: '',
    requests: [] as string[],
  }
  const runner = makeRecordingCommandRunner(
    (command, args) => {
      const probe = state.onProbe?.(command, args)
      if (probe) return probe
      const line = [command, ...args].join(' ')
      if (line === 'npm prefix -g') return Effect.succeed({ stdout: '/usr/local\n', exitCode: 0 })
      if (args[0] === '--version') {
        const version = state.versions[command]
        return Effect.succeed(version ? { stdout: version, exitCode: 0 } : { stdout: '', exitCode: 1 })
      }
      if (command === 'npm' && args[0] === 'outdated') {
        const out = state.outdated[args.at(-1) ?? ''] ?? '{}'
        return Effect.succeed({ stdout: out, exitCode: out === '{}' ? 0 : 1 })
      }
      return Effect.succeed({ stdout: '', exitCode: 1 })
    },
    (command, args) =>
      Effect.suspend(() => {
        if (state.startError) return Effect.fail(state.startError)
        const run = state.onStart(command, args)
        return Effect.succeed({
          pid: 1,
          exitCode: run.exit,
          isRunning: Effect.succeed(false),
          stdout: chunks(run.stdout),
          stderr: chunks(run.stderr),
          all: run.all ?? Stream.empty,
          kill: Effect.void,
        } satisfies CommandHandle)
      }),
  )
  const settings = harnessSettingsStoreLayer({ persistence: harnessSettingsMemoryPersistence() }).pipe(
    Layer.provide(cipher),
  )
  const http = HttpClient.make((request, url) =>
    Effect.sync(() => {
      state.requests.push(url.toString())
      return HttpClientResponse.fromWeb(request, new Response(state.release))
    }),
  )
  const deps = Layer.mergeAll(
    settings,
    Layer.succeed(HttpClient.HttpClient, http),
    runner.layer,
    harnessInstallationGateLayer,
    Layer.succeed(HarnessMaintenanceEvents, {
      publish: rows =>
        Effect.sync(() => state.published.push(rows)).pipe(Effect.andThen(Effect.suspend(() => state.onPublish(rows)))),
    }),
  )
  const layer = harnessMaintenanceLayer({
    specs: harnesses,
    host: {
      platform: 'linux',
      env: {},
      which: command => state.which[command] ?? null,
      realpath: path => {
        if (path === '/usr/local/bin/codex') return '/usr/local/lib/node_modules/@openai/codex/cli.js'
        if (path === '/usr/local/bin/gemini') return '/usr/local/lib/node_modules/@google/gemini-cli/cli.js'
        return path
      },
      exists: () => false,
      packageVersion: () => null,
      resolveBinaryOverride: path => path,
      ...host,
    },
    onUpdated: instanceId =>
      Effect.sync(() => {
        state.updated.push(instanceId)
      }).pipe(Effect.andThen(Effect.suspend(() => state.onRefresh))),
  }).pipe(Layer.provideMerge(deps))
  return { state, runner, layer }
}

type World = ReturnType<typeof world>

const run = <A, E>(
  w: World,
  program: Effect.Effect<A, E, HarnessMaintenance | HarnessSettingsStore | HarnessInstallationGate>,
) => Effect.runPromise(program.pipe(Effect.provide(w.layer)))

const TERMINAL = new Set(['succeeded', 'failed', 'unchanged'])

const rowOf = (kind: HarnessKind) =>
  Effect.gen(function* () {
    const rows = yield* (yield* HarnessMaintenance).list
    return rows.find(row => row.driver === kind)
  })

/** Real-clock poll until the kind's update state matches. */
const waitFor = (kind: HarnessKind, predicate: (row: HarnessMaintenanceRow) => boolean) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 400; attempt++) {
      const row = yield* rowOf(kind)
      if (row && predicate(row)) return row
      yield* Effect.sleep(5)
    }
    throw new Error(`timed out waiting for ${kind}`)
  })
const settledRow = (kind: HarnessKind) =>
  waitFor(kind, row => row.updateState !== null && TERMINAL.has(row.updateState.status))

describe('harness maintenance service', () => {
  it('checks detected kinds through the owning CLI and lists without running commands', async () => {
    const w = world()
    const result = await run(
      w,
      Effect.gen(function* () {
        const service = yield* HarnessMaintenance
        const checked = yield* service.check()
        const calls = w.runner.calls.length
        const listed = yield* service.list
        return { checked, listed, callsAfterList: w.runner.calls.length - calls }
      }),
    )
    expect(result.callsAfterList).toBe(0)
    expect(result.listed).toEqual(result.checked)
    expect(result.checked.map(row => row.driver)).toEqual(['codex', 'gemini'])
    expect(result.checked[0]?.advisory).toEqual({
      status: 'behind_latest',
      ownership: 'npm',
      currentVersion: '1.0.0',
      latestVersion: '1.1.0',
      updateCommand: 'npm install -g --allow-scripts=@openai/codex @openai/codex@latest',
      canUpdate: true,
    })
    expect(result.checked[0]?.checkedAt).toEqual(expect.any(String))
    expect(w.state.published.at(-1)).toEqual(result.checked)
    expect(w.runner.calls.some(call => call.command === 'npm' && call.args.includes('outdated'))).toBe(true)
  })

  it('starts before the shell can answer whether encryption is available', async () => {
    const waitingForShell = Layer.effect(
      SecretCipher,
      Effect.map(SecretCipher, cipher => SecretCipher.of({ ...cipher, isAvailable: Effect.never })),
    ).pipe(Layer.provide(SecretCipher.unavailable))
    const rows = await run(
      world({}, specs, waitingForShell),
      Effect.flatMap(HarnessMaintenance, service => service.list),
    )
    expect(rows).toEqual([])
  })

  it('skips disabled kinds and respects the binary path override', async () => {
    const w = world()
    w.state.versions['/custom/codex'] = 'codex-cli 1.1.0'
    const rows = await run(
      w,
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        yield* store.apply({ _tag: 'set-enabled', instanceId: 'gemini', enabled: false })
        yield* store.apply({ _tag: 'set-runtime', instanceId: 'codex', binaryPath: '/custom/codex', launchArgs: null })
        const service = yield* HarnessMaintenance
        const notDetected = yield* Effect.flip(service.check('gemini'))
        return { rows: yield* service.check(), notDetected }
      }),
    )
    expect(rows.notDetected).toEqual(new HarnessMaintenanceError({ code: 'not-detected' }))
    expect(rows.rows.map(row => row.driver)).toEqual(['codex'])
    expect(rows.rows[0]?.advisory).toMatchObject({ ownership: 'unknown', currentVersion: '1.1.0', canUpdate: false })
    expect(w.runner.calls.some(call => call.command === '/custom/codex')).toBe(true)
  })

  it('checks extra instances by id and drops the advisory when an instance is removed', async () => {
    const w = world()
    w.state.versions['/custom/work-codex'] = 'codex-cli 1.2.0'
    await run(
      w,
      Effect.gen(function* () {
        const store = yield* HarnessSettingsStore
        const service = yield* HarnessMaintenance
        yield* store.apply({
          _tag: 'create',
          instanceId: 'workCodex',
          instance: { driver: 'codex', displayName: 'Work Codex', config: { binaryPath: '/custom/work-codex' } },
        })
        yield* store.apply({
          _tag: 'create',
          instanceId: 'externalAgent',
          instance: { driver: 'acp-registry' },
        })
        const checked = yield* service.check()
        expect(checked).toMatchObject([
          { instanceId: 'codex', driver: 'codex', advisory: { currentVersion: '1.0.0' } },
          { instanceId: 'gemini', driver: 'gemini' },
          {
            instanceId: 'workCodex',
            driver: 'codex',
            displayName: 'Work Codex',
            advisory: { currentVersion: '1.2.0' },
          },
        ])
        const unavailable = yield* service.check('externalAgent').pipe(Effect.flip)
        expect(unavailable.code).toBe('not-detected')
        yield* store.apply({ _tag: 'remove', instanceId: 'workCodex' })
        expect((yield* service.list).map(row => row.instanceId)).toEqual(['codex', 'gemini'])
      }),
    )
  })

  it('updates, verifies the new version, and asks the orchestrator to refresh', async () => {
    const w = world()
    w.state.onStart = () => {
      w.state.versions['/usr/local/bin/codex'] = 'codex-cli 1.1.0'
      w.state.outdated['@openai/codex'] = '{}'
      return { stdout: 'added 1 package\n', exit: Effect.succeed(0) }
    }
    const result = await run(
      w,
      Effect.gen(function* () {
        const service = yield* HarnessMaintenance
        const queued = yield* service.update('codex')
        return { queued, settled: yield* settledRow('codex') }
      }),
    )
    expect(result.queued.updateState).toMatchObject({ status: 'queued', message: UPDATE_MESSAGES.queued })
    expect(result.settled.updateState).toMatchObject({
      status: 'succeeded',
      message: 'Harness updated.',
      outputTail: 'added 1 package',
    })
    expect(result.settled.advisory).toMatchObject({ status: 'current', currentVersion: '1.1.0' })
    expect(w.runner.starts.map(start => [start.command, ...start.args])).toEqual([
      ['npm', 'install', '-g', '--allow-scripts=@openai/codex', '@openai/codex@latest'],
    ])
    expect(w.runner.starts[0]?.options.pipeStderr).toBe(true)
    expect(w.state.updated).toEqual(['codex'])
    const statuses = w.state.published.map(rows => rows.find(row => row.driver === 'codex')?.updateState?.status)
    expect(statuses).toEqual(expect.arrayContaining(['queued', 'running', 'succeeded']))
  })

  it('finishes as unchanged when the version did not move', async () => {
    const w = world()
    const row = await run(
      w,
      Effect.gen(function* () {
        yield* (yield* HarnessMaintenance).update('codex')
        return yield* settledRow('codex')
      }),
    )
    expect(row.updateState).toMatchObject({ status: 'unchanged', message: UPDATE_MESSAGES.behind })
  })

  it('reports an improved version below the known latest as unchanged', async () => {
    const w = world()
    w.state.onStart = () => {
      w.state.versions['/usr/local/bin/codex'] = '1.0.1'
      w.state.outdated['@openai/codex'] = '{}'
      return { exit: Effect.succeed(0) }
    }
    const row = await run(
      w,
      Effect.gen(function* () {
        yield* (yield* HarnessMaintenance).update('codex')
        return yield* settledRow('codex')
      }),
    )
    expect(row.updateState).toMatchObject({ status: 'unchanged', message: UPDATE_MESSAGES.behind })
    expect(row.advisory).toMatchObject({ status: 'behind_latest', currentVersion: '1.0.1', latestVersion: '1.1.0' })
  })

  it('fails verification when the updater removes the binary', async () => {
    const w = world()
    w.state.onStart = () => {
      delete w.state.which.codex
      w.state.which['codex-acp'] = '/usr/local/bin/codex-acp'
      w.state.versions['/usr/local/bin/codex-acp'] = '9.0.0'
      return { exit: Effect.succeed(0) }
    }
    const row = await run(
      w,
      Effect.gen(function* () {
        yield* (yield* HarnessMaintenance).update('codex')
        return yield* settledRow('codex')
      }),
    )
    expect(row.updateState).toMatchObject({ status: 'failed', message: UPDATE_MESSAGES.missing })
    expect(row.advisory.currentVersion).toBeNull()
    expect(w.state.updated).toEqual(['codex'])
  })

  it.each(['', '{}'])('continues when npm exits 1 with %j and no version evidence', async stdout => {
    const w = world()
    w.state.onProbe = (_command, args) => (args[0] === 'outdated' ? Effect.succeed({ stdout, exitCode: 1 }) : undefined)
    const row = await run(
      w,
      Effect.gen(function* () {
        yield* (yield* HarnessMaintenance).update('codex')
        return yield* settledRow('codex')
      }),
    )
    expect(row.advisory.status).toBe('unknown')
    expect(row.updateState).toMatchObject({ status: 'unchanged', message: UPDATE_MESSAGES.unchanged })
    expect(w.runner.starts).toHaveLength(1)
  })

  it('keeps spawn errors fixed even when the error contains subprocess or filesystem text', async () => {
    const w = world()
    w.state.startError = new CommandError({ reason: 'spawn', command: 'npm', message: 'raw failure at /secret/path' })
    const row = await run(
      w,
      Effect.gen(function* () {
        yield* (yield* HarnessMaintenance).update('codex')
        return yield* settledRow('codex')
      }),
    )
    expect(row.updateState).toMatchObject({ status: 'failed', message: UPDATE_MESSAGES.spawn, outputTail: null })
    expect(w.state.updated).toEqual([])
  })

  it('skips the command when the installation is already up to date', async () => {
    const w = world()
    w.state.outdated['@openai/codex'] = '{}'
    const row = await run(
      w,
      Effect.gen(function* () {
        yield* (yield* HarnessMaintenance).update('codex')
        return yield* settledRow('codex')
      }),
    )
    expect(row.updateState).toMatchObject({ status: 'unchanged', message: 'Already up to date.' })
    expect(w.runner.starts).toEqual([])
  })

  it('rejects a second update of the same kind and queues kinds sharing an installation', async () => {
    const w = world()
    const release = Effect.runSync(Deferred.make<number>())
    w.state.onStart = command => ({ exit: command === 'npm' ? Deferred.await(release) : Effect.succeed(0) })
    const result = await run(
      w,
      Effect.gen(function* () {
        const service = yield* HarnessMaintenance
        yield* service.update('codex')
        yield* waitFor('codex', row => row.updateState?.message?.startsWith('Running') === true)
        const busy = yield* Effect.flip(service.update('codex'))
        const queued = yield* service.update('gemini')
        yield* Effect.sleep(30)
        const stillQueued = yield* rowOf('gemini')
        w.state.onStart = () => ({ exit: Effect.succeed(0) })
        yield* Deferred.succeed(release, 0)
        return { busy, queued, stillQueued, codex: yield* settledRow('codex'), gemini: yield* settledRow('gemini') }
      }),
    )
    expect(result.busy).toEqual(new HarnessMaintenanceError({ code: 'busy' }))
    expect(result.queued.updateState).toMatchObject({
      status: 'queued',
      message: 'Waiting for another harness update to finish.',
    })
    expect(result.stillQueued?.updateState?.status).toBe('queued')
    expect(result.codex.updateState?.status).not.toBe('failed')
    expect(result.gemini.updateState?.status).not.toBe('failed')
    expect(w.runner.starts.map(start => start.args.at(-1))).toEqual([
      '@openai/codex@latest',
      '@google/gemini-cli@latest',
    ])
  })

  it('fails when the installation changed while the update waited for the lock', async () => {
    const w = world()
    const release = Effect.runSync(Deferred.make<number>())
    w.state.onStart = () => ({ exit: Deferred.await(release) })
    const row = await run(
      w,
      Effect.gen(function* () {
        const service = yield* HarnessMaintenance
        yield* service.update('gemini')
        yield* waitFor('gemini', candidate => candidate.updateState?.message?.startsWith('Running') === true)
        yield* service.update('codex')
        w.state.which.codex = '/home/u/.bun/bin/codex'
        w.state.versions['/home/u/.bun/bin/codex'] = 'codex-cli 1.0.0'
        yield* Deferred.succeed(release, 0)
        return yield* settledRow('codex')
      }),
    )
    expect(row.updateState).toMatchObject({
      status: 'failed',
      message: 'Harness installation changed. Refresh and try again.',
    })
    expect(w.runner.starts).toHaveLength(1)
  })

  it('rechecks the CLI real path after sessions drain, even when manager and prefix match', async () => {
    let target = '/usr/local/lib/node_modules/@openai/codex/cli.js'
    const w = world({ realpath: path => (path.endsWith('/bin/codex') ? target : path) })
    const row = await run(
      w,
      Effect.gen(function* () {
        const gate = yield* HarnessInstallationGate
        const entered = yield* Deferred.make<undefined>()
        const release = yield* Deferred.make<undefined>()
        const session = yield* Effect.forkChild(
          gate.withSession('codex', Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)))),
        )
        yield* Deferred.await(entered)
        yield* (yield* HarnessMaintenance).update('codex')
        yield* waitFor('codex', row => row.updateState?.message === UPDATE_MESSAGES.draining)
        target = '/usr/local/lib/node_modules/@openai/codex/other.js'
        yield* Deferred.succeed(release, undefined)
        yield* Fiber.join(session)
        return yield* settledRow('codex')
      }),
    )
    expect(row.updateState).toMatchObject({ status: 'failed', message: UPDATE_MESSAGES.changed })
    expect(w.runner.starts).toEqual([])
  })

  it('holds queued sessions through version verification and catalog refresh', async () => {
    const w = world()
    const order: string[] = []
    const row = await run(
      w,
      Effect.gen(function* () {
        const service = yield* HarnessMaintenance
        const gate = yield* HarnessInstallationGate
        const verifying = yield* Deferred.make<undefined>()
        const finishProbe = yield* Deferred.make<undefined>()
        const refreshing = yield* Deferred.make<undefined>()
        const finishRefresh = yield* Deferred.make<undefined>()
        w.state.onStart = () => {
          w.state.onProbe = (_command, args) =>
            args[0] === '--version'
              ? Deferred.succeed(verifying, undefined).pipe(
                  Effect.andThen(Deferred.await(finishProbe)),
                  Effect.tap(() => Effect.sync(() => order.push('verified'))),
                  Effect.as({ stdout: '1.1.0', exitCode: 0 }),
                )
              : undefined
          return { exit: Effect.succeed(0) }
        }
        w.state.onRefresh = service.invalidate().pipe(
          Effect.andThen(Deferred.succeed(refreshing, undefined)),
          Effect.andThen(Deferred.await(finishRefresh)),
          Effect.tap(() => Effect.sync(() => order.push('refreshed'))),
        )
        yield* service.update('codex')
        yield* Deferred.await(verifying)
        const session = yield* Effect.forkChild(
          gate.withSession(
            'codex',
            Effect.sync(() => order.push('session')),
          ),
          {
            startImmediately: true,
          },
        )
        expect(order).toEqual([])
        yield* Deferred.succeed(finishProbe, undefined)
        yield* Deferred.await(refreshing)
        expect(order).toEqual(['verified'])
        yield* Deferred.succeed(finishRefresh, undefined)
        yield* Fiber.join(session)
        return yield* settledRow('codex')
      }),
    )
    expect(row.updateState?.status).toBe('succeeded')
    expect(order).toEqual(['verified', 'refreshed', 'session'])
  })

  it('refuses an update through the resolved npm shim when the install prefix is unsafe', async () => {
    const prefix = String.raw`C:\programs&tools`
    const codex = prefix + '\\codex.exe'
    const w = world({
      platform: 'win32',
      which: command => (command === 'npm' ? String.raw`C:\node\npm.cmd` : command === 'codex' ? codex : null),
      realpath: path => (path === codex ? prefix + '\\node_modules\\@openai\\codex\\codex.exe' : path),
    })
    w.state.versions[codex] = '1.0.0'
    w.state.onProbe = (_command, args) =>
      args.includes('prefix') ? Effect.succeed({ stdout: String.raw`C:\other`, exitCode: 0 }) : undefined
    const row = await run(
      w,
      Effect.gen(function* () {
        yield* (yield* HarnessMaintenance).update('codex')
        return yield* settledRow('codex')
      }),
    )
    expect(row.updateState).toMatchObject({ status: 'failed', message: UPDATE_MESSAGES.unsafe })
    expect(w.runner.calls.some(call => call.args.includes('outdated'))).toBe(false)
    expect(w.runner.starts).toEqual([])
  })

  it('registers an interruptible worker even if the RPC caller is cancelled during queued publication', async () => {
    const w = world()
    const row = await run(
      w,
      Effect.gen(function* () {
        const service = yield* HarnessMaintenance
        const publishing = yield* Deferred.make<undefined>()
        const finishPublish = yield* Deferred.make<undefined>()
        w.state.onPublish = rows =>
          rows.some(row => row.updateState?.status === 'queued')
            ? Deferred.succeed(publishing, undefined).pipe(Effect.andThen(Deferred.await(finishPublish)))
            : Effect.void
        const caller = yield* Effect.forkChild(service.update('codex'))
        yield* Deferred.await(publishing)
        const interrupt = yield* Effect.forkChild(Fiber.interrupt(caller), { startImmediately: true })
        yield* Deferred.succeed(finishPublish, undefined)
        yield* Fiber.join(interrupt)
        return yield* settledRow('codex')
      }),
    )
    expect(row.updateState?.status).toBe('unchanged')
    expect(w.runner.starts).toHaveLength(1)
  })

  it('rolls back a failed registration and preserves the results of a concurrent check', async () => {
    const w = world()
    const row = await run(
      w,
      Effect.gen(function* () {
        const service = yield* HarnessMaintenance
        const publishing = yield* Deferred.make<undefined>()
        const failPublish = yield* Deferred.make<undefined>()
        w.state.onPublish = () =>
          Deferred.succeed(publishing, undefined).pipe(
            Effect.andThen(Deferred.await(failPublish)),
            Effect.andThen(Effect.die('queued publication failed')),
          )
        const caller = yield* Effect.forkChild(Effect.exit(service.update('codex')))
        yield* Deferred.await(publishing)
        w.state.onPublish = () => Effect.void
        yield* service.check('codex')
        yield* Deferred.succeed(failPublish, undefined)
        expect((yield* Fiber.join(caller))._tag).toBe('Failure')
        expect(yield* rowOf('codex')).toMatchObject({ instanceId: 'codex', updateState: null })
        yield* service.update('codex')
        return yield* settledRow('codex')
      }),
    )
    expect(row.updateState?.status).toBe('unchanged')
    expect(w.runner.starts).toHaveLength(1)
  })

  it('drops only the affected kind on a runtime change and rejects an in-flight stale check', async () => {
    const w = world()
    await run(
      w,
      Effect.gen(function* () {
        const service = yield* HarnessMaintenance
        const settings = yield* HarnessSettingsStore
        yield* service.check()
        const probing = yield* Deferred.make<undefined>()
        const finishProbe = yield* Deferred.make<undefined>()
        w.state.onProbe = (command, args) =>
          command.endsWith('/bin/codex') && args[0] === '--version'
            ? Deferred.succeed(probing, undefined).pipe(
                Effect.andThen(Deferred.await(finishProbe)),
                Effect.as({ stdout: '1.0.0', exitCode: 0 }),
              )
            : undefined
        const check = yield* Effect.forkChild(Effect.flip(service.check('codex')))
        yield* Deferred.await(probing)
        yield* settings.apply({
          _tag: 'set-runtime',
          instanceId: 'codex',
          binaryPath: '/custom/codex',
          launchArgs: null,
        })
        for (let attempt = 0; attempt < 20 && (yield* rowOf('codex')); attempt++) yield* Effect.yieldNow
        expect((yield* service.list).map(row => row.driver)).toEqual(['gemini'])
        yield* Deferred.succeed(finishProbe, undefined)
        expect((yield* Fiber.join(check)).code).toBe('not-detected')
        expect((yield* service.list).map(row => row.driver)).toEqual(['gemini'])
        yield* service.invalidate('gemini')
        expect(yield* service.list).toEqual([])
      }),
    )
  })

  it('reports the last error line and a capped, sanitized output tail on failure', async () => {
    const w = world()
    let duplicateReads = 0
    w.state.onStart = () => ({
      stdout: ['🙂'.repeat(3_000) + '\n', 'progress done\n', 'partial sk-uncollected'],
      stderr: [
        "\x1b[31mnpm error EACCES: permission denied, mkdir '/opt/private/npm'\x1b[0m\nnpm error token npm_",
        'abcdefghijklmnopqrstuvwx\n',
      ],
      all: Stream.fromEffect(
        Effect.sync(() => {
          duplicateReads += 1
          return encoder.encode('duplicate')
        }),
      ),
      exit: Effect.succeed(243),
    })
    const row = await run(
      w,
      Effect.gen(function* () {
        yield* (yield* HarnessMaintenance).update('codex')
        return yield* settledRow('codex')
      }),
    )
    expect(row.updateState?.status).toBe('failed')
    expect(row.updateState?.message).toBe(UPDATE_MESSAGES.failed + ' npm error token [redacted]')
    const tail = row.updateState?.outputTail ?? ''
    expect(Buffer.byteLength(tail)).toBeLessThanOrEqual(10_000)
    expect(tail).not.toMatch(/partial|uncollected|duplicate|\/opt\/private/)
    expect(tail).not.toContain('\x1b')
    expect(tail).toContain('progress done')
    expect(duplicateReads).toBe(1)
    expect(w.state.updated).toEqual(['codex'])
    const messages = w.state.published.flatMap(rows =>
      rows.flatMap(row => (row.updateState?.status === 'running' ? [row.updateState.message] : [])),
    )
    expect(messages).toContain('Running npm install…')
    expect(messages.join(' ')).not.toMatch(/EACCES|progress done|partial/)
  })

  it('times out after 30 minutes', async () => {
    const w = world()
    w.state.onStart = () => ({ exit: Effect.never })
    const row = await Effect.runPromise(
      Effect.gen(function* () {
        yield* (yield* HarnessMaintenance).update('codex')
        for (let minute = 0; minute < 35; minute++) {
          yield* TestClock.adjust(Duration.minutes(1))
          for (let i = 0; i < 5; i++) yield* Effect.yieldNow
        }
        return yield* rowOf('codex')
      }).pipe(Effect.provide(w.layer), Effect.provide(TestClock.layer())),
    )
    expect(row?.updateState).toMatchObject({ status: 'failed', message: 'The update timed out after 30 minutes.' })
  })

  it('marks an interrupted update as stopped on shutdown', async () => {
    const w = world()
    w.state.onStart = () => ({ exit: Effect.never })
    await run(
      w,
      Effect.gen(function* () {
        yield* (yield* HarnessMaintenance).update('codex')
        yield* waitFor('codex', row => row.updateState?.message?.startsWith('Running') === true)
      }),
    )
    const last = w.state.published.at(-1)?.find(row => row.driver === 'codex')
    expect(last?.updateState).toMatchObject({ status: 'failed', message: 'Update stopped before it finished.' })
  })

  it('checks automatically after launch and every hour only while the toggle is on', async () => {
    const w = world()
    const probes = () => w.runner.calls.filter(call => call.command === '/usr/local/bin/codex').length
    const settle = Effect.gen(function* () {
      for (let i = 0; i < 20; i++) yield* Effect.yieldNow
    })
    const counts = await Effect.runPromise(
      Effect.gen(function* () {
        yield* HarnessMaintenance
        const store = yield* HarnessSettingsStore
        yield* settle
        const atLaunch = probes()
        yield* TestClock.adjust(Duration.seconds(16))
        yield* settle
        const afterDelay = probes()
        yield* TestClock.adjust(Duration.hours(1))
        yield* settle
        const afterInterval = probes()
        yield* store.apply({ _tag: 'set-automatic-update-checks', enabled: false })
        yield* settle
        yield* TestClock.adjust(Duration.hours(9))
        yield* settle
        const whileOff = probes()
        yield* store.apply({ _tag: 'set-automatic-update-checks', enabled: true })
        yield* settle
        yield* TestClock.adjust(Duration.seconds(16))
        yield* settle
        return { atLaunch, afterDelay, afterInterval, whileOff, reenabled: probes() }
      }).pipe(Effect.provide(w.layer), Effect.provide(TestClock.layer())),
    )
    expect(counts).toEqual({ atLaunch: 0, afterDelay: 1, afterInterval: 2, whileOff: 2, reenabled: 3 })
  })
})

describe('harness maintenance by installation owner', () => {
  it('finds and installs a native Codex update in the home that owns it', async () => {
    const w = world({ realpath: () => '/srv/codex/packages/standalone/releases/1.0.0/codex' }, [codexSpec])
    w.state.release = '{"tag_name":"rust-v1.1.0"}'
    w.state.onStart = () => {
      w.state.versions['/usr/local/bin/codex'] = 'codex-cli 1.1.0'
      return { exit: Effect.succeed(0) }
    }
    const result = await run(
      w,
      Effect.gen(function* () {
        const service = yield* HarnessMaintenance
        const [checked] = yield* service.check()
        yield* service.update('codex')
        return { checked, settled: yield* settledRow('codex') }
      }),
    )
    expect(result.checked?.advisory).toMatchObject({
      status: 'behind_latest',
      ownership: 'native',
      latestVersion: '1.1.0',
      canUpdate: true,
    })
    expect(result.settled.updateState?.status).toBe('succeeded')
    expect(w.runner.starts).toMatchObject([
      { command: '/usr/local/bin/codex', args: ['update'], options: { env: { CODEX_HOME: '/srv/codex' } } },
    ])
    expect(new Set(w.state.requests)).toEqual(new Set(['https://releases.openai.com/codex/channels/latest']))
  })

  it('makes no request until a check runs, and keeps a known update when a later check fails', async () => {
    const w = world({ realpath: () => '/srv/codex/packages/standalone/releases/1.0.0/codex' }, [codexSpec])
    w.state.release = '{"tag_name":"rust-v1.1.0"}'
    await run(
      w,
      Effect.gen(function* () {
        const service = yield* HarnessMaintenance
        yield* service.list
        expect(w.state.requests).toEqual([])
        yield* service.check()
        w.state.release = 'unavailable'
        yield* service.invalidate()
        const [row] = yield* service.check()
        expect(row?.advisory).toMatchObject({ status: 'behind_latest', latestVersion: '1.1.0' })
      }),
    )
    expect(w.state.requests).toHaveLength(2)
  })

  it('installs the exact version pnpm reported', async () => {
    const w = world({ realpath: () => '/home/u/.local/share/pnpm/global/5/codex' })
    w.state.onProbe = (command, args) =>
      command === 'pnpm' && args[0] === 'outdated'
        ? Effect.succeed({ stdout: '{"@openai/codex":{"latest":"1.1.0"}}', exitCode: 1 })
        : undefined
    const row = await run(
      w,
      Effect.gen(function* () {
        yield* (yield* HarnessMaintenance).update('codex')
        return yield* settledRow('codex')
      }),
    )
    expect(row.advisory.updateCommand).toBe('pnpm add -g @openai/codex@1.1.0')
    expect(w.runner.starts.map(start => start.args)).toEqual([['add', '-g', '@openai/codex@1.1.0']])
  })

  it('refreshes Homebrew once for all kinds, and only for a check the user starts', async () => {
    const w = world({
      realpath: path => path.replace(/^\/usr\/local\/bin\/(.+)$/, '/usr/local/Cellar/$1/1.0.0/bin/$1'),
    })
    w.state.which.brew = '/usr/local/bin/brew'
    w.state.onProbe = (command, args) => {
      if (!command.endsWith('/brew')) return undefined
      const answers: Record<string, string> = {
        '--prefix': '/usr/local',
        config: 'HOMEBREW_VERSION: 5.0.0',
        info: '{"formulae":[{"versions":{"stable":"1.2.0"}}]}',
      }
      return Effect.succeed({ stdout: answers[args[0] ?? ''] ?? '', exitCode: 0 })
    }
    const refreshes = () => w.runner.calls.filter(call => call.args[0] === 'update').length
    await run(
      w,
      Effect.gen(function* () {
        const service = yield* HarnessMaintenance
        yield* service.update('codex')
        const updated = yield* settledRow('codex')
        expect(updated.advisory).toMatchObject({ ownership: 'brew', latestVersion: '1.2.0' })
        expect(refreshes()).toBe(0)
        yield* service.check()
        expect(refreshes()).toBe(1)
      }),
    )
  })
})

describe('harness installation gate', () => {
  it('drains in-flight sessions before an update and holds new sessions until it finishes', async () => {
    const gate = makeHarnessInstallationGate()
    const log: string[] = []
    await Effect.runPromise(
      Effect.gen(function* () {
        const sessionDone = yield* Deferred.make<undefined>()
        const session = yield* Effect.forkChild(
          gate.withSession(
            'codex',
            Effect.sync(() => log.push('session:start')).pipe(
              Effect.andThen(Deferred.await(sessionDone)),
              Effect.andThen(Effect.sync(() => log.push('session:end'))),
            ),
          ),
        )
        yield* Effect.sleep(5)
        const update = yield* Effect.forkChild(
          gate.exclusive(
            'codex',
            Effect.sync(() => log.push('update')),
          ),
        )
        yield* Effect.sleep(5)
        const late = yield* Effect.forkChild(
          gate.withSession(
            'codex',
            Effect.sync(() => log.push('late-session')),
          ),
        )
        const other = yield* Effect.forkChild(
          gate.withSession(
            'gemini',
            Effect.sync(() => log.push('other-kind')),
          ),
        )
        yield* Effect.sleep(5)
        expect(log).toEqual(['session:start', 'other-kind'])
        yield* Deferred.succeed(sessionDone, undefined)
        yield* Fiber.join(session)
        yield* Fiber.join(update)
        yield* Fiber.join(late)
        yield* Fiber.join(other)
      }),
    )
    expect(log).toEqual(['session:start', 'other-kind', 'session:end', 'update', 'late-session'])
  })

  it('admits a same-kind child fiber while the update drains its parent', async () => {
    const gate = makeHarnessInstallationGate()
    const order: string[] = []
    await Effect.runPromise(
      Effect.gen(function* () {
        const parentEntered = yield* Deferred.make<undefined>()
        const startChild = yield* Deferred.make<undefined>()
        const parent = yield* Effect.forkChild(
          gate.withSession(
            'codex',
            Effect.gen(function* () {
              yield* Deferred.succeed(parentEntered, undefined)
              yield* Deferred.await(startChild)
              const child = yield* Effect.forkChild(
                gate.withSession(
                  'codex',
                  Effect.sync(() => order.push('child')),
                ),
              )
              yield* Fiber.join(child)
              order.push('parent')
            }),
          ),
        )
        yield* Deferred.await(parentEntered)
        const update = yield* Effect.forkChild(
          gate.exclusive(
            'codex',
            Effect.sync(() => order.push('update')),
          ),
          {
            startImmediately: true,
          },
        )
        const other = yield* Effect.forkChild(
          gate.withSession(
            'codex',
            Effect.sync(() => order.push('other')),
          ),
          {
            startImmediately: true,
          },
        )
        yield* Deferred.succeed(startChild, undefined)
        yield* Fiber.join(parent)
        yield* Fiber.join(update)
        yield* Fiber.join(other)
      }).pipe(Effect.timeout('1 second')),
    )
    expect(order).toEqual(['child', 'parent', 'update', 'other'])
  })

  it('keeps draining an explicitly admitted child after its parent exits', async () => {
    const gate = makeHarnessInstallationGate()
    await Effect.runPromise(
      Effect.gen(function* () {
        const parentEntered = yield* Deferred.make<symbol>()
        const childEntered = yield* Deferred.make<undefined>()
        const finishParent = yield* Deferred.make<undefined>()
        const finishChild = yield* Deferred.make<undefined>()
        const updating = yield* Deferred.make<undefined>()
        const parent = yield* Effect.forkChild(
          gate.withSession('codex', admission =>
            Deferred.succeed(parentEntered, admission).pipe(Effect.andThen(Deferred.await(finishParent))),
          ),
        )
        const admission = yield* Deferred.await(parentEntered)
        const update = yield* Effect.forkChild(gate.exclusive('codex', Deferred.succeed(updating, undefined)), {
          startImmediately: true,
        })
        const child = yield* Effect.forkChild(
          gate.withSession(
            'codex',
            Deferred.succeed(childEntered, undefined).pipe(Effect.andThen(Deferred.await(finishChild))),
            admission,
          ),
        )
        yield* Deferred.await(childEntered)
        yield* Deferred.succeed(finishParent, undefined)
        yield* Fiber.join(parent)
        expect(yield* Deferred.isDone(updating)).toBe(false)
        yield* Deferred.succeed(finishChild, undefined)
        yield* Fiber.join(child)
        yield* Fiber.join(update)
        expect(yield* Deferred.isDone(updating)).toBe(true)
      }).pipe(Effect.timeout('1 second')),
    )
  })

  it.each(['forged', 'expired', 'different kind'] as const)('refuses a %s admission during a drain', async invalid => {
    const gate = makeHarnessInstallationGate()
    const order: string[] = []
    await Effect.runPromise(
      Effect.gen(function* () {
        const expired = yield* gate.withSession('codex', admission => Effect.succeed(admission))
        const otherEntered = yield* Deferred.make<symbol>()
        const parentEntered = yield* Deferred.make<undefined>()
        const finish = yield* Deferred.make<undefined>()
        const other = yield* Effect.forkChild(
          gate.withSession('gemini', admission =>
            Deferred.succeed(otherEntered, admission).pipe(Effect.andThen(Deferred.await(finish))),
          ),
        )
        const otherAdmission = yield* Deferred.await(otherEntered)
        const parent = yield* Effect.forkChild(
          gate.withSession(
            'codex',
            Deferred.succeed(parentEntered, undefined).pipe(Effect.andThen(Deferred.await(finish))),
          ),
        )
        yield* Deferred.await(parentEntered)
        const update = yield* Effect.forkChild(
          gate.exclusive(
            'codex',
            Effect.sync(() => order.push('update')),
          ),
          { startImmediately: true },
        )
        const admission = { forged: Symbol(), expired, 'different kind': otherAdmission }[invalid]
        const child = yield* Effect.forkChild(
          gate.withSession(
            'codex',
            Effect.sync(() => order.push('child')),
            admission,
          ),
          { startImmediately: true },
        )
        expect(order).toEqual([])
        yield* Deferred.succeed(finish, undefined)
        yield* Fiber.join(parent)
        yield* Fiber.join(other)
        yield* Fiber.join(update)
        yield* Fiber.join(child)
      }).pipe(Effect.timeout('1 second')),
    )
    expect(order).toEqual(['update', 'child'])
  })

  it('is provided as a layer', async () => {
    const value = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* (yield* HarnessInstallationGate).withSession('pi', Effect.succeed(1))
      }).pipe(Effect.provide(harnessInstallationGateLayer)),
    )
    expect(value).toBe(1)
  })
})

describe('harness maintenance handlers', () => {
  it('maps typed failures to RPC codes', async () => {
    const fake = Layer.succeed(
      HarnessMaintenance,
      HarnessMaintenance.of({
        list: Effect.succeed([]),
        check: () => Effect.fail(new HarnessMaintenanceError({ code: 'not-detected' })),
        invalidate: () => Effect.void,
        update: () => Effect.fail(new HarnessMaintenanceError({ code: 'busy' })),
      }),
    )
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* RpcTest.makeClient(HarnessMaintenanceRpcGroup)
          return {
            list: yield* client['harnessMaintenance:list'](),
            check: yield* Effect.flip(client['harnessMaintenance:check']({ instanceId: 'codex' })),
            update: yield* Effect.flip(client['harnessMaintenance:update']({ instanceId: 'codex' })),
          }
        }),
      ).pipe(Effect.provide(harnessMaintenanceHandlers().pipe(Layer.provide(fake)))),
    )
    expect(result.list).toEqual([])
    expect(result.check).toMatchObject({ code: 'not-detected', message: 'This Harness is not installed.' })
    expect(result.update).toMatchObject({ code: 'busy', message: 'An update for this Harness is already running.' })
  })
})
