import type { AnalyticsCallError } from '@watchtower/shared/rpc/errors'
import type { ScanResult } from '@watchtower/shared/schemas/ipc'
import { LedgerUnavailable } from '@watchtower/shared/schemas/ledger-status'
import type { OverviewPayload, OverviewScope } from '@watchtower/shared/schemas/overview'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import type * as RpcClientError from 'effect/rpc/RpcClientError'

import { PanelRoleClient } from '@/renderer/orb/panel-role-client.js'
import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { scanStateAtom } from '@/renderer/platform/atoms/scan-atoms.js'
import { keyOfScope } from '@/renderer/platform/lib/query-keys'
import { runtime } from '@/renderer/platform/renderer-runtime.js'

/** The panel has no Scope selector: today is the headline and 30 days feed the trend. */
export const ORB_SCOPES = {
  today: { period: 'today' },
  recent: { period: '30days' },
} as const satisfies Record<string, OverviewScope>

export type PanelOverviewQuery = (
  scope: OverviewScope,
  selectionId: string,
) => Atom.Atom<AsyncResult.AsyncResult<OverviewPayload | null, AnalyticsCallError | RpcClientError.RpcClientError>>

const panelOverviewQuery: PanelOverviewQuery = (scope, selectionId) =>
  PanelRoleClient.query(
    'overview:query',
    { scope },
    { serializationKey: selectionId, reactivityKeys: ['ledger', 'pricing'] },
  )

export function createPanelAtoms(
  factory: Atom.RegistryRuntimeFactory = runtime,
  query: PanelOverviewQuery = panelOverviewQuery,
) {
  const remote = factory(Layer.empty)
  const querySlot = (scope: OverviewScope) =>
    createRpcQuerySlot({ key: keyOfScope, query: (_request, selectionId) => query(scope, selectionId) })

  const orbTodaySlot = querySlot(ORB_SCOPES.today)
  const orbRecentSlot = querySlot(ORB_SCOPES.recent)

  const loadOrbOverviewAtom = remote.fn<undefined>()((_, get) =>
    Effect.gen(function* () {
      get.set(orbTodaySlot.requestAtom, ORB_SCOPES.today)
      get.set(orbRecentSlot.requestAtom, ORB_SCOPES.recent)
      yield* Effect.all([
        Effect.result(get.result(orbTodaySlot.resultAtom)),
        Effect.result(get.result(orbRecentSlot.resultAtom)),
      ])
    }),
  )

  const orbOverviewLoadedAtom = Atom.keepAlive(
    Atom.readable(get => {
      const today = get(orbTodaySlot.resultAtom)
      const recent = get(orbRecentSlot.resultAtom)
      return !AsyncResult.isInitial(today) && !AsyncResult.isInitial(recent)
    }),
  )

  return { orbTodaySlot, orbRecentSlot, loadOrbOverviewAtom, orbOverviewLoadedAtom }
}

export function createPanelScanCommandAtoms<Service, RuntimeError>(
  rpcRuntime: Atom.AtomRuntime<Service, RuntimeError>,
  startScan: (get: Atom.FnContext) => Effect.Effect<ScanResult, unknown, Service>,
) {
  const pendingAtom = Atom.keepAlive(Atom.make(false))
  const errorAtom = Atom.keepAlive(Atom.make<string | null>(null))
  const startScanAtom = rpcRuntime.fn<undefined>()(
    (_, get) =>
      Effect.suspend(() => {
        const registry = get.registry
        if (registry.get(pendingAtom) || registry.get(scanStateAtom).scanning) return Effect.succeed(undefined)
        registry.set(pendingAtom, true)
        registry.set(errorAtom, null)
        return Effect.gen(function* () {
          const result = yield* Effect.result(startScan(get))
          if (result._tag === 'Failure') {
            // A damaged or rebuilding ledger refuses the scan with its own message; the app window offers the rebuild.
            registry.set(
              errorAtom,
              result.failure instanceof LedgerUnavailable
                ? result.failure.message
                : 'Could not start a scan. Check the connection and try again.',
            )
            return undefined
          }
          const scan = result.success
          if (!scan.ok && !scan.aborted && !scan.alreadyRunning)
            registry.set(errorAtom, scan.error ?? 'Scan could not be started. Try again.')
          return scan
        }).pipe(Effect.ensuring(Effect.sync(() => registry.set(pendingAtom, false))))
      }),
    { concurrent: true },
  )
  return { startScanAtom, pendingAtom, errorAtom }
}

export const { orbTodaySlot, orbRecentSlot, loadOrbOverviewAtom, orbOverviewLoadedAtom } = createPanelAtoms()

const startScanRpc = PanelRoleClient.mutation('scan:start')

export const {
  startScanAtom,
  pendingAtom: scanStartPendingAtom,
  errorAtom: scanStartErrorAtom,
} = createPanelScanCommandAtoms(PanelRoleClient.runtime, get => get.setResult(startScanRpc, { payload: {} }))
