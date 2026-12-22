import type { WorkspaceConnectionInspection } from '@watchtower/shared/schemas/workspace-connections'
import * as Data from 'effect/Data'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'

import { keepAliveFamily } from '../model-picker/inspection-family.js'

const runtime = ApplicationClient.runtime.factory(get =>
  Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer),
)

const connectionListRequest = {}
/** Disabled Harnesses are absent (ADR 0048). */
export const workspaceConnectionsQueryAtom = ApplicationClient.query(
  'workspace:listConnections',
  connectionListRequest,
  {
    serializationKey: 'workspace-connections',
  },
)

/** One refresh of Harness detection reports several `HarnessesChanged` events in quick succession. */
export const HARNESS_RUNTIME_DEBOUNCE_MS = 250

/** Read it only through the debounce. */
const harnessRuntimeSignalAtom = Atom.keepAlive(Atom.make(0))

/**
 * Every cached inspection depends on it, so an environment or argument change that keeps the connection id still
 * re-inspects.
 */
export const harnessRuntimeRevisionAtom = Atom.keepAlive(
  Atom.debounce(harnessRuntimeSignalAtom, HARNESS_RUNTIME_DEBOUNCE_MS),
)

/** A burst of events lists the connections once. */
const connectionListSyncAtom = Atom.keepAlive(
  Atom.readable(get => {
    // Subscribing does not build the debounced atom, and an unbuilt one would publish the first event at once.
    get.once(harnessRuntimeRevisionAtom)
    get.subscribe(harnessRuntimeRevisionAtom, () => get.registry.refresh(workspaceConnectionsQueryAtom))
    return null
  }),
)

/** The previous facts stay on screen while the refresh runs. */
export function invalidateWorkspaceConnections(registry: AtomRegistry.AtomRegistry): void {
  registry.get(connectionListSyncAtom)
  registry.update(harnessRuntimeSignalAtom, count => count + 1)
}

/** True while the list is loading, so a first read is never blocked. */
const connectionListedAtom = Atom.family((connectionId: string) =>
  Atom.readable(get => {
    const list = Option.getOrNull(AsyncResult.value(get(workspaceConnectionsQueryAtom)))
    return list === null || list.items.some(item => item.connectionId === connectionId)
  }),
)

/** For a connection that is no longer listed. */
export class ConnectionUnlistedError extends Data.TaggedError('ConnectionUnlistedError')<{
  readonly connectionId: string
}> {}

/**
 * Kept for the app session. A connection that left the list reads neither the revision nor the RPC until it returns.
 */
export const connectionInspectionAtom = keepAliveFamily((connectionId: string) =>
  runtime.atom(get => {
    const listed = get(connectionListedAtom(connectionId))
    if (listed) get(harnessRuntimeRevisionAtom)
    return Effect.gen(function* () {
      if (!listed) return yield* new ConnectionUnlistedError({ connectionId })
      const client = yield* ApplicationClient
      return yield* client('workspace:inspectConnection', { connectionId })
    })
  }),
)

export const idleConnectionInspectionAtom = Atom.make(AsyncResult.initial<WorkspaceConnectionInspection, unknown>())

/** Empty until a caller names one. */
export const inspectionFocusAtom = Atom.keepAlive(Atom.make(''))
