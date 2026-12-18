import { RegistryContext } from '@effect/atom-react'
import { NativeRpcError, NativeRpcGroup } from '@watchtower/shared/rpc/native'
import {
  LEDGER_DAMAGED_MESSAGE,
  LEDGER_REBUILDING_MESSAGE,
  type LedgerStatus,
  LedgerUnavailable,
} from '@watchtower/shared/schemas/ledger-status'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Logger from 'effect/Logger'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import * as References from 'effect/References'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import {
  createNativeApplicationCapabilities,
  type NativeApplicationServices,
} from '../src/platform/electron/main/application/native-capabilities.js'
import { prewarmLedgerMcpAfterRecovery } from '../src/platform/electron/main/ledger-mcp-prewarm.js'
import { type LedgerClient, LedgerWorker } from '../src/platform/electron/main/ledger-worker.js'
import { nativeHandlers, type NativeRpcCapabilities } from '../src/platform/electron/main/rpc/native-handlers.js'
import { DbWorkerRequestError } from '../src/platform/electron/workers/db-worker.js'
import type { LedgerMcpEndpoint } from '../src/platform/mcp/ledger-endpoint.js'
import { LocalLedgerMcp } from '../src/platform/mcp/local-ledger-mcp.js'
import type { LedgerMcpQueries } from '../src/platform/mcp/query-api.js'
import { TooltipProvider } from '../src/renderer/components/ui/tooltip.js'
import { coachSkillDetectionSlot } from '../src/renderer/features/coach-skills/skill-detection-atoms.js'
import { SuggestedSkillChips } from '../src/renderer/features/coach-skills/SuggestedSkillChips.js'
import { createExportAtoms } from '../src/renderer/features/settings/export-atoms.js'
import { createPanelScanCommandAtoms } from '../src/renderer/orb/panel-atoms.js'
import { ledgerStatusAtom } from '../src/renderer/platform/atoms/ledger-status-atoms.js'
import { createScanAtoms } from '../src/renderer/platform/atoms/scan-atoms.js'
import { remoteErrorOf } from '../src/renderer/platform/hooks/use-remote-query.js'
import { type Remote, remoteLedgerUnavailable } from '../src/renderer/platform/lib/remote.js'
import { makeSettingsRpcTestClient } from './settings-rpc-test-helper.js'

const filename = '/data/ledger.db'
const damaged: LedgerStatus = { _tag: 'damaged', filename, reason: 'corrupt' }

/** What the ledger owner's client fails a refused worker request with. */
const refusedByWorker = (tag: 'scan:start' | 'export:json') =>
  DbWorkerRequestError.fromCause(tag, LedgerUnavailable.of('damaged'))

const unexpected = () => Effect.die(new Error('unexpected native operation'))

function capabilities(overrides: Partial<NativeRpcCapabilities>): NativeRpcCapabilities {
  return {
    startScan: unexpected,
    isScanActive: unexpected,
    getUpdateStatus: unexpected,
    checkForUpdates: unexpected,
    downloadUpdate: unexpected,
    installUpdate: unexpected,
    exportData: unexpected,
    getLedgerMcpStatus: unexpected,
    setLedgerMcpStartupMode: unexpected,
    getLedgerMcpConnection: unexpected,
    regenerateLedgerMcpToken: unexpected,
    getAppVersion: unexpected,
    dismissSkill: unexpected,
    saveSkill: unexpected,
    ...overrides,
  }
}

/** Sets a command atom and waits for its settled result. */
const dispatch = <Arg, A, E>(registry: AtomRegistry.AtomRegistry, atom: Atom.AtomResultFn<Arg, A, E>, arg: Arg) =>
  Effect.callback<AsyncResult.AsyncResult<A, E>>(resume => {
    let unsubscribe: () => void = () => undefined
    unsubscribe = registry.subscribe(atom, result => {
      if (!result.waiting && !AsyncResult.isInitial(result)) {
        unsubscribe()
        resume(Effect.succeed(result))
      }
    })
    registry.set(atom, arg)
  })

describe('native RPCs while the ledger is unavailable', () => {
  it.effect('fail with LedgerUnavailable, directly or inside a worker failure, and log nothing', () =>
    Effect.gen(function* () {
      const logged: unknown[] = []
      const capture = Logger.make<unknown, undefined>(options => {
        logged.push(options.message)
      })
      const failures = yield* Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(NativeRpcGroup)
        return {
          scan: yield* Effect.flip(client['scan:start']({})),
          active: yield* Effect.flip(client['scan:active']()),
          exported: yield* Effect.flip(client.export({ format: 'json' })),
          mcpStatus: yield* Effect.flip(client['ledger-mcp:status']()),
          connection: yield* Effect.flip(client['ledger-mcp:connection']()),
          dismissed: yield* Effect.flip(
            client['skills:dismiss']({ source: 'skill', name: 'candidate', reason: 'not reusable' }),
          ),
          version: yield* Effect.flip(client['app:version']()),
        }
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            nativeHandlers(
              capabilities({
                startScan: () => Effect.fail(refusedByWorker('scan:start')),
                isScanActive: () => Effect.fail(refusedByWorker('scan:start')),
                exportData: () => Effect.fail(LedgerUnavailable.of('rebuilding')),
                getLedgerMcpStatus: () => Effect.fail(refusedByWorker('scan:start')),
                getLedgerMcpConnection: () => Effect.fail(LedgerUnavailable.of('damaged')),
                dismissSkill: () => Effect.fail(refusedByWorker('scan:start')),
                getAppVersion: () => Effect.fail(LedgerUnavailable.of('damaged')),
              }),
            ),
            Logger.layer([capture]),
            Layer.succeed(References.MinimumLogLevel, 'All'),
          ),
        ),
      )
      expect(failures.scan).toEqual(LedgerUnavailable.of('damaged'))
      expect(failures.active).toEqual(LedgerUnavailable.of('damaged'))
      expect(failures.exported).toEqual(LedgerUnavailable.of('rebuilding'))
      expect(failures.mcpStatus).toEqual(LedgerUnavailable.of('damaged'))
      expect(failures.connection).toEqual(LedgerUnavailable.of('damaged'))
      expect(failures.dismissed).toEqual(LedgerUnavailable.of('damaged'))
      // Operations that do not touch the ledger keep their one generic error.
      expect(failures.version).toEqual(
        new NativeRpcError({ code: 'operation-failed', message: 'Native operation failed' }),
      )
      expect(logged).toHaveLength(1)
    }),
  )

  it.effect('refuses an export before the save dialog opens', () =>
    Effect.gen(function* () {
      let dialogs = 0
      const native = createNativeApplicationCapabilities({
        workerReady: Effect.fail(LedgerUnavailable.of('damaged')),
        ledgerQueries: {} as LedgerMcpQueries,
        requestCsvFolder: () => Promise.reject(new Error('unexpected CSV export')),
        version: '1.2.3',
        skillDirectory: '/skills',
        exportDirectory: () => '/exports',
        showSaveDialog: async () => {
          dialogs += 1
          return { canceled: true }
        },
      })
      const failures = yield* Effect.forEach(['csv', 'json'] as const, format =>
        Effect.flip(native.exportData({ format }) as Effect.Effect<unknown, unknown, NativeApplicationServices>),
      ).pipe(Effect.provide(Layer.empty as Layer.Layer<NativeApplicationServices>))
      expect(failures).toEqual([LedgerUnavailable.of('damaged'), LedgerUnavailable.of('damaged')])
      expect(dialogs).toBe(0)
    }),
  )
})

describe('renderer callers of ledger-backed native RPCs', () => {
  const failingWorker = async () => {
    throw new Error('unexpected worker operation')
  }

  it.effect('the export reports the ledger message', () =>
    Effect.gen(function* () {
      const runtime = Atom.context()
      const client = makeSettingsRpcTestClient(runtime, failingWorker, {
        exportData: () => Effect.fail(refusedByWorker('export:json')),
      })
      const atoms = createExportAtoms(client)
      const registry = AtomRegistry.make()
      yield* dispatch(registry, atoms.exportNowAtom, undefined)
      expect(registry.get(atoms.machineAtom)).toEqual({
        state: 'failed',
        format: 'csv',
        message: LEDGER_DAMAGED_MESSAGE,
      })
      registry.dispose()
    }),
  )

  it.effect('a refused scan resolves to the ledger message for the caller to raise, and becomes the scan error', () =>
    Effect.gen(function* () {
      const runtime = Atom.context()
      const atoms = createScanAtoms(
        makeSettingsRpcTestClient(runtime, failingWorker, {
          startScan: () => Effect.fail(refusedByWorker('scan:start')),
        }),
        runtime,
      )
      const registry = AtomRegistry.make()
      const result = yield* dispatch(registry, atoms.refreshScanAtom, undefined)
      expect(result).toMatchObject({ _tag: 'Success', value: LEDGER_DAMAGED_MESSAGE })
      expect(registry.get(atoms.scanStateAtom).scanError).toBe(LEDGER_DAMAGED_MESSAGE)
      registry.dispose()
    }),
  )

  it.effect('the orb panel shows the ledger message instead of the connection hint', () =>
    Effect.gen(function* () {
      const command = createPanelScanCommandAtoms(Atom.context()(Layer.empty), () =>
        Effect.fail(LedgerUnavailable.of('rebuilding')),
      )
      const registry = AtomRegistry.make()
      yield* dispatch(registry, command.startScanAtom, undefined)
      expect(registry.get(command.errorAtom)).toBe(LEDGER_REBUILDING_MESSAGE)
      registry.dispose()
    }),
  )
})

describe('ledger MCP prewarm after a rebuild', () => {
  const endpoint = {} as LedgerMcpEndpoint

  const harness = (startupMode: 'at-launch' | 'on-demand', initial: LedgerStatus = damaged) =>
    Effect.gen(function* () {
      const status = yield* SubscriptionRef.make<LedgerStatus>(initial)
      const connected = yield* Deferred.make<boolean>()
      let connections = 0
      const client = {
        rpc: { 'ledger-mcp:startup:get': () => Effect.succeed(startupMode) },
      } as unknown as LedgerClient
      const layer = Layer.mergeAll(
        Layer.mock(LedgerWorker)({
          filename,
          currentUnsafe: () => client,
          statusChanges: SubscriptionRef.changes(status),
          current: Effect.succeed(Option.some(client)),
        }),
        Layer.mock(LocalLedgerMcp)({
          connection: () =>
            Effect.sync(() => {
              connections += 1
            }).pipe(Effect.andThen(Deferred.succeed(connected, true)), Effect.as(endpoint)),
        }),
      )
      const fiber = yield* Effect.forkChild(prewarmLedgerMcpAfterRecovery.pipe(Effect.provide(layer)))
      return { status, connected, fiber, connections: () => connections }
    })

  it.effect('starts the endpoint once the ledger is ready again when the startup setting asks for it', () =>
    Effect.gen(function* () {
      const { status, connected, fiber, connections } = yield* harness('at-launch')
      yield* Effect.yieldNow
      expect(connections()).toBe(0)
      yield* SubscriptionRef.set(status, { _tag: 'rebuilding', filename })
      yield* SubscriptionRef.set(status, { _tag: 'ready' })
      yield* Deferred.await(connected)
      expect(connections()).toBe(1)
      yield* Fiber.interrupt(fiber)
    }),
  )

  it.effect('leaves the endpoint stopped when the setting is on demand', () =>
    Effect.gen(function* () {
      const { status, fiber, connections } = yield* harness('on-demand')
      yield* SubscriptionRef.set(status, { _tag: 'ready' })
      for (let index = 0; index < 5; index++) yield* Effect.yieldNow
      expect(connections()).toBe(0)
      yield* Fiber.interrupt(fiber)
    }),
  )

  it.effect('leaves a launch that opens straight to ready to the launch prewarm', () =>
    Effect.gen(function* () {
      const { status, fiber, connections } = yield* harness('at-launch', { _tag: 'opening' })
      yield* SubscriptionRef.set(status, { _tag: 'ready' })
      for (let index = 0; index < 5; index++) yield* Effect.yieldNow
      expect(connections()).toBe(0)
      yield* Fiber.interrupt(fiber)
    }),
  )
})

describe('views that read the ledger without RemoteBoundary', () => {
  it.effect('know a read refused by the ledger from other failures', () =>
    Effect.sync(() => {
      const refused: Remote<never> = { _tag: 'Failed', error: remoteErrorOf(LedgerUnavailable.of('damaged')) }
      const failed: Remote<never> = { _tag: 'Failed', error: { kind: 'failed', message: 'nope' } }
      const stale: Remote<number> = { _tag: 'Ready', data: 1, refreshing: false, staleError: refused.error }
      expect(remoteLedgerUnavailable(failed, refused)).toBe(true)
      expect(remoteLedgerUnavailable(stale)).toBe(true)
      expect(remoteLedgerUnavailable(failed, { _tag: 'Loading' })).toBe(false)
    }),
  )

  it.effect('the Coach suggested skills show the damaged-ledger state', () =>
    Effect.sync(() => {
      const registry = AtomRegistry.make({
        initialValues: [
          [coachSkillDetectionSlot.requestAtom, { scope: { period: 'today' }, frequency: 5, spread: 2 }],
          [coachSkillDetectionSlot.resultAtom, AsyncResult.fail(LedgerUnavailable.of('damaged'))],
        ],
      })
      registry.set(ledgerStatusAtom, damaged)
      const markup = renderToStaticMarkup(
        createElement(
          RegistryContext.Provider,
          { value: registry },
          createElement(TooltipProvider, null, createElement(SuggestedSkillChips, { onSeed: () => undefined })),
        ),
      )
      expect(markup).toContain('data-slot="damaged-ledger"')
      expect(markup).toContain(filename)
      registry.dispose()
    }),
  )
})
