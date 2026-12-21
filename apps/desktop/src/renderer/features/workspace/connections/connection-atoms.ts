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
/** The detected, enabled Harness Connections (disabled Harnesses are absent, ADR 0048). */
export const workspaceConnectionsQueryAtom = ApplicationClient.query(
  'workspace:listConnections',
  connectionListRequest,
  {
    serializationKey: 'workspace-connections',
  },
)

/** How long Harness change events keep coalescing before the connections are re-listed and re-inspected. One refresh
 *  of Harness detection reports several `HarnessesChanged` events in quick succession. */
export const HARNESS_RUNTIME_DEBOUNCE_MS = 250

/** Counts `HarnessesChanged` events. Written by `invalidateWorkspaceConnections`, read only through the debounce. */
const harnessRuntimeSignalAtom = Atom.keepAlive(Atom.make(0))

/** Bumped once per burst of Harness events, after they have been quiet for `HARNESS_RUNTIME_DEBOUNCE_MS`. Every cached
 *  inspection depends on it, so an environment or argument change that keeps a connection id still re-inspects that
 *  connection. */
export const harnessRuntimeRevisionAtom = Atom.keepAlive(
  Atom.debounce(harnessRuntimeSignalAtom, HARNESS_RUNTIME_DEBOUNCE_MS),
)

/** Re-lists the connections whenever the debounced revision moves, so a burst of events lists them once. */
const connectionListSyncAtom = Atom.keepAlive(
  Atom.readable(get => {
    // Subscribing does not build the debounced atom, and an unbuilt one would publish the first event at once.
    get.once(harnessRuntimeRevisionAtom)
    get.subscribe(harnessRuntimeRevisionAtom, () => get.registry.refresh(workspaceConnectionsQueryAtom))
    return null
  }),
)

/** The lifecycle `HarnessesChanged` handler: schedules one re-list of the connections and one re-inspection of every
 *  inspected one. The previous facts stay on screen while the refresh runs. */
export function invalidateWorkspaceConnections(registry: AtomRegistry.AtomRegistry): void {
  registry.get(connectionListSyncAtom)
  registry.update(harnessRuntimeSignalAtom, count => count + 1)
}

/** Whether a connection is still in the detected list. True while the list is loading, so a first read is never
 *  blocked. Only changes when this connection appears or disappears. */
const connectionListedAtom = Atom.family((connectionId: string) =>
  Atom.readable(get => {
    const list = Option.getOrNull(AsyncResult.value(get(workspaceConnectionsQueryAtom)))
    return list === null || list.items.some(item => item.connectionId === connectionId)
  }),
)

/** Failure of the inspection of a connection that is no longer listed. */
export class ConnectionUnlistedError extends Data.TaggedError('ConnectionUnlistedError')<{
  readonly connectionId: string
}> {}

/** One inspection per connection, kept for the app session. Reading a member starts its inspection once. A connection
 *  that left the list stops following Harness changes (it reads neither the revision nor the RPC) until it returns. */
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

/** Stands in for a connection that is not yet known, so no inspection is started for it. */
export const idleConnectionInspectionAtom = Atom.make(AsyncResult.initial<WorkspaceConnectionInspection, unknown>())

/** The connection that caller-level inspection reports on. Empty until a caller names one. */
export const inspectionFocusAtom = Atom.keepAlive(Atom.make(''))
