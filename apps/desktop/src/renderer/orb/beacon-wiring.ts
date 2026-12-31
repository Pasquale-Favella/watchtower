import type { BeaconLifecycleFrame } from '@watchtower/shared/rpc/lifecycle'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { BeaconRoleClient } from '@/renderer/orb/beacon-role-client.js'
import { orbSummaryAtom } from '@/renderer/orb/chats-atoms.js'
import { placementAtom } from '@/renderer/orb/placement-atoms.js'
import { scanStateAtom } from '@/renderer/platform/atoms/scan-atoms'
import { RendererProtocolLayer } from '@/renderer/platform/lib/rpc-connection'
import {
  type RoleConnectionReadiness,
  type RoleLifecycleCursor,
  runRoleLifecycle,
} from '@/renderer/platform/lib/rpc-events.js'
import { registry, runtime } from '@/renderer/platform/renderer-runtime.js'

export const beaconEventsReadyAtom = Atom.keepAlive(Atom.make<RoleConnectionReadiness>('inactive'))

function applyScanActivity(
  owner: AtomRegistry.AtomRegistry,
  activity: {
    scanning: boolean
    progress: null | { stage: 'pricing' | 'parse' | 'port-in'; provider?: string; processed?: number }
    error: string | null
  },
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
    scanning: activity.scanning,
    scanError: activity.error,
    progress,
    stage: activity.progress?.stage ?? null,
  })
}

export function applyBeaconLifecycleFrame(
  frame: BeaconLifecycleFrame,
  cursor: RoleLifecycleCursor,
  owner: AtomRegistry.AtomRegistry,
): Effect.Effect<boolean> {
  if (frame._tag === 'Snapshot') {
    if (cursor.epoch === frame.state.epoch && frame.state.sequence < cursor.sequence) {
      owner.set(beaconEventsReadyAtom, 'ready')
      return Effect.succeed(true)
    }
    cursor.epoch = frame.state.epoch
    cursor.sequence = frame.state.sequence
    applyScanActivity(owner, frame.state.scanActivity)
    owner.set(beaconEventsReadyAtom, 'ready')
    return Effect.succeed(true)
  }
  if (cursor.epoch === undefined || frame.envelope.epoch !== cursor.epoch) return Effect.succeed(false)
  if (frame.envelope.sequence <= cursor.sequence) return Effect.succeed(true)
  cursor.sequence = frame.envelope.sequence
  const event = frame.envelope.event
  switch (event._tag) {
    case 'ScanProgress':
      applyScanActivity(owner, { scanning: true, progress: event.progress, error: null })
      break
    case 'ScanError':
      applyScanActivity(owner, { scanning: false, progress: null, error: event.message })
      break
    case 'ScanIdle':
      applyScanActivity(owner, { scanning: false, progress: null, error: null })
      break
  }
  return Effect.succeed(true)
}

const beaconRuntime = runtime((get: Atom.AtomContext) =>
  Layer.merge(get(BeaconRoleClient.runtime.layer), RendererProtocolLayer),
)
const beaconLifecycleAtom = beaconRuntime.atom(get =>
  runRoleLifecycle(get, {
    readinessAtom: beaconEventsReadyAtom,
    events: () =>
      Effect.gen(function* () {
        const client = yield* BeaconRoleClient
        return client('beacon:events', undefined)
      }),
    apply: applyBeaconLifecycleFrame,
  }),
)

const shellEventsReadyAtom = Atom.keepAlive(Atom.make<RoleConnectionReadiness>('inactive'))
const placementEventsAtom = beaconRuntime.atom(get =>
  runRoleLifecycle(get, {
    readinessAtom: shellEventsReadyAtom,
    events: () => Effect.map(BeaconRoleClient, rpc => rpc('shell:events', undefined)),
    apply: event =>
      Effect.sync(() => {
        if (event._tag === 'Ready') {
          if (event.placement) get.registry.set(placementAtom, event.placement)
          get.registry.set(shellEventsReadyAtom, 'ready')
        } else if (event._tag === 'Placement') get.registry.set(placementAtom, event.placement)
        return true
      }),
  }),
)

const chatsReadyAtom = Atom.keepAlive(Atom.make<RoleConnectionReadiness>('inactive'))
const chatSummaryEventsAtom = beaconRuntime.atom(get =>
  runRoleLifecycle(get, {
    readinessAtom: chatsReadyAtom,
    events: () => Effect.map(BeaconRoleClient, rpc => rpc('orb-chats:summary', undefined)),
    apply: summary =>
      Effect.sync(() => {
        get.registry.set(orbSummaryAtom, summary)
        get.registry.set(chatsReadyAtom, 'ready')
        return true
      }),
  }),
)

/** The beacon receives lifecycle activity, its main-owned placement and counts of chats, never their text. */
export function subscribeToOrbBeacon(owner: AtomRegistry.AtomRegistry = registry): () => void {
  const stopLifecycle = owner.mount(beaconLifecycleAtom)
  const stopPlacement = owner.mount(placementEventsAtom)
  const stopChats = owner.mount(chatSummaryEventsAtom)
  let mounted = true
  return () => {
    if (!mounted) return
    mounted = false
    stopChats()
    stopPlacement()
    stopLifecycle()
  }
}
