import type { PanelLifecycleEvent, PanelLifecycleFrame } from '@watchtower/shared/rpc/lifecycle'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import * as Reactivity from 'effect/reactivity/Reactivity'

import { applyPanelChats, applyPanelPlacement } from '@/renderer/orb/chats-atoms.js'
import { orbRecentSlot, orbTodaySlot } from '@/renderer/orb/panel-atoms.js'
import { PanelRoleClient } from '@/renderer/orb/panel-role-client.js'
import { configInvalidationRevisionAtom } from '@/renderer/platform/atoms/config-change-atoms'
import { restartRpcQuery } from '@/renderer/platform/atoms/rpc-query'
import { scanStateAtom } from '@/renderer/platform/atoms/scan-atoms'
import { currencyChangedAtom } from '@/renderer/platform/atoms/settings-atoms'
import { RendererProtocolLayer } from '@/renderer/platform/lib/rpc-connection'
import {
  type RoleConnectionReadiness,
  type RoleLifecycleCursor,
  runRoleLifecycle,
} from '@/renderer/platform/lib/rpc-events.js'
import { registry, runtime } from '@/renderer/platform/renderer-runtime.js'

export const panelEventsReadyAtom = Atom.keepAlive(Atom.make<RoleConnectionReadiness>('inactive'))

function applyScanActivity(
  owner: AtomRegistry.AtomRegistry,
  activity: {
    scanning: boolean
    progress: null | { stage: 'pricing' | 'parse' | 'port-in'; provider?: string; processed?: number }
    error: string | null
  },
  hydrated?: boolean,
): void {
  const current = owner.get(scanStateAtom)
  const progress = activity.progress?.provider
    ? [
        {
          provider: activity.progress.provider,
          processed: activity.progress.processed ?? 0,
          done: activity.progress.stage === 'port-in',
        },
      ]
    : []
  owner.set(scanStateAtom, {
    ...current,
    ...(hydrated === undefined ? {} : { hydrated }),
    scanning: activity.scanning,
    scanError: activity.error,
    progress,
    stage: activity.progress?.stage ?? null,
  })
}

export interface PanelQueryReset {
  readonly reset: (owner: AtomRegistry.AtomRegistry) => void
}

const panelQueryReset: PanelQueryReset = {
  reset: owner => {
    restartRpcQuery(owner, orbTodaySlot)
    restartRpcQuery(owner, orbRecentSlot)
  },
}

export function applyPanelLifecycleFrame(
  frame: PanelLifecycleFrame,
  cursor: RoleLifecycleCursor,
  owner: AtomRegistry.AtomRegistry,
  queries: PanelQueryReset = panelQueryReset,
): Effect.Effect<boolean, never, Reactivity.Reactivity> {
  if (frame._tag === 'Snapshot') {
    const state = frame.state
    if (cursor.epoch === state.epoch && state.sequence < cursor.sequence) {
      owner.set(panelEventsReadyAtom, 'ready')
      return Effect.succeed(true)
    }
    const epochChanged = cursor.epoch !== undefined && cursor.epoch !== state.epoch
    const reset = epochChanged || (cursor.generation !== undefined && cursor.generation !== state.resetGeneration)
    if (reset) queries.reset(owner)
    cursor.epoch = state.epoch
    cursor.sequence = state.sequence
    cursor.generation = state.resetGeneration
    applyScanActivity(owner, state.scanActivity, state.hasScanned)
    owner.set(currencyChangedAtom, state.currency)
    const settled = reset ? Effect.void : Reactivity.invalidate(['ledger', 'pricing'])
    return settled.pipe(
      Effect.tap(() => Effect.sync(() => owner.set(panelEventsReadyAtom, 'ready'))),
      Effect.as(true),
    )
  }

  if (cursor.epoch === undefined || frame.envelope.epoch !== cursor.epoch) return Effect.succeed(false)
  if (frame.envelope.sequence <= cursor.sequence) return Effect.succeed(true)
  if (cursor.generation !== undefined && frame.envelope.ledgerGeneration < cursor.generation)
    return Effect.succeed(true)
  if (
    cursor.generation !== undefined &&
    frame.envelope.ledgerGeneration > cursor.generation &&
    frame.envelope.event._tag !== 'LedgerReset'
  )
    return Effect.succeed(false)
  cursor.sequence = frame.envelope.sequence
  const event: PanelLifecycleEvent = frame.envelope.event
  switch (event._tag) {
    case 'ScanProgress':
      applyScanActivity(owner, { scanning: true, progress: event.progress, error: null })
      return Effect.succeed(true)
    case 'ScanError':
      applyScanActivity(owner, { scanning: false, progress: null, error: event.message })
      return Effect.succeed(true)
    case 'ScanIdle':
      applyScanActivity(owner, { scanning: false, progress: null, error: null })
      return Effect.succeed(true)
    case 'LedgerChanged':
      applyScanActivity(owner, { scanning: false, progress: null, error: null }, true)
      return Reactivity.invalidate(['ledger', 'pricing']).pipe(Effect.as(true))
    case 'ConfigChanged':
      return Reactivity.invalidate(['pricing']).pipe(
        Effect.tap(() => Effect.sync(() => owner.set(configInvalidationRevisionAtom, frame.envelope.configRevision))),
        Effect.as(true),
      )
    case 'CurrencyChanged':
      owner.set(currencyChangedAtom, event.currency)
      return Effect.succeed(true)
    case 'LedgerReset':
      if (cursor.generation !== undefined && event.ledgerGeneration <= cursor.generation) return Effect.succeed(true)
      queries.reset(owner)
      cursor.generation = event.ledgerGeneration
      applyScanActivity(owner, { scanning: false, progress: null, error: null }, false)
      return Effect.succeed(true)
  }
}

const panelRuntime = runtime((get: Atom.AtomContext) =>
  Layer.merge(get(PanelRoleClient.runtime.layer), RendererProtocolLayer),
)
const panelLifecycleAtom = panelRuntime.atom(get =>
  runRoleLifecycle(get, {
    readinessAtom: panelEventsReadyAtom,
    events: () =>
      Effect.gen(function* () {
        const client = yield* PanelRoleClient
        return client('panel:events', undefined)
      }),
    apply: applyPanelLifecycleFrame,
  }),
)

const shellEventsReadyAtom = Atom.keepAlive(Atom.make<RoleConnectionReadiness>('inactive'))
const placementEventsAtom = panelRuntime.atom(get =>
  runRoleLifecycle(get, {
    readinessAtom: shellEventsReadyAtom,
    events: () => Effect.map(PanelRoleClient, rpc => rpc('shell:events', undefined)),
    apply: event =>
      Effect.sync(() => {
        if (event._tag === 'Ready') {
          if (event.placement) applyPanelPlacement(get.registry, event.placement)
          get.registry.set(shellEventsReadyAtom, 'ready')
        } else if (event._tag === 'Placement') applyPanelPlacement(get.registry, event.placement)
        return true
      }),
  }),
)

const chatsReadyAtom = Atom.keepAlive(Atom.make<RoleConnectionReadiness>('inactive'))
const chatsEventsAtom = panelRuntime.atom(get =>
  runRoleLifecycle(get, {
    readinessAtom: chatsReadyAtom,
    events: () => Effect.map(PanelRoleClient, rpc => rpc('orb-chats:list', undefined)),
    apply: chats =>
      Effect.sync(() => {
        applyPanelChats(get.registry, chats)
        get.registry.set(chatsReadyAtom, 'ready')
        return true
      }),
  }),
)

export function subscribeToOrbPanel(owner: AtomRegistry.AtomRegistry = registry): () => void {
  const stopLifecycle = owner.mount(panelLifecycleAtom)
  const stopPlacement = owner.mount(placementEventsAtom)
  const stopChats = owner.mount(chatsEventsAtom)
  let mounted = true
  return () => {
    if (!mounted) return
    mounted = false
    stopChats()
    stopPlacement()
    stopLifecycle()
  }
}
