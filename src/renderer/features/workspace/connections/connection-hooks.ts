import { RegistryContext, useAtomValue } from '@effect/atom-react'
import type * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import { useContext, useEffect } from 'react'

import { pinWindowAtom, remoteOf } from '@/renderer/platform/hooks/use-remote-query.js'
import { type Remote, remoteData } from '@/renderer/platform/lib/remote.js'
import type {
  WorkspaceConnection,
  WorkspaceConnectionInspection,
  WorkspaceConnectionList,
} from '@/shared/schemas/workspace-connections.js'

import { readInspection } from '../model-picker/inspection-family.js'
import {
  connectionInspectionAtom,
  idleConnectionInspectionAtom,
  workspaceConnectionsQueryAtom,
} from './connection-atoms.js'

const workspaceConnectionsResult = Atom.keepAlive(Atom.readable(get => get(workspaceConnectionsQueryAtom)))

type InspectionAtom = Atom.Atom<AsyncResult.AsyncResult<WorkspaceConnectionInspection, unknown>>

function inspectionAtom(connectionId: string | null): InspectionAtom {
  return connectionId ? connectionInspectionAtom(connectionId) : idleConnectionInspectionAtom
}

/** Reads the inert detected catalog without opening Workspace storage. */
export function useWorkspaceConnections(): Remote<WorkspaceConnectionList> {
  const registry = useContext(RegistryContext)
  useEffect(() => pinWindowAtom(registry, workspaceConnectionsResult), [registry])
  const result = useAtomValue(workspaceConnectionsResult)
  return remoteOf(result)
}

export interface WorkspaceConnectionCatalog {
  readonly inspection: WorkspaceConnectionInspection | null
  readonly pending: boolean
  readonly failed: boolean
  readonly retry: () => void
}

/** Inspection state of one connection, cached per connection for the app session. Switching back shows the cached
 *  facts at once. A refresh keeps the previous value on screen. A changed connection list re-inspects this one. */
export function useWorkspaceConnectionCatalog(connectionId: string): WorkspaceConnectionCatalog {
  const registry = useContext(RegistryContext)
  const items = remoteData(useWorkspaceConnections())?.items ?? null
  const known = items !== null && items.some(item => item.connectionId === connectionId)
  const reading = readInspection(useAtomValue(inspectionAtom(known ? connectionId : null)))
  useReinspectOnConnectionListChange(connectionId)
  return {
    inspection: reading.value,
    pending: reading.pending,
    failed: reading.failed,
    retry: () => {
      if (known) registry.refresh(connectionInspectionAtom(connectionId))
    },
  }
}

/** A changed connection list re-inspects this connection; the first list seen only becomes the baseline. */
function useReinspectOnConnectionListChange(connectionId: string): void {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    let seenList: string | null = null
    return registry.subscribe(
      workspaceConnectionsResult,
      result => {
        const items = remoteData(remoteOf(result))?.items ?? null
        if (items === null) return
        const listKey = connectionListKey(items)
        const previous = seenList
        seenList = listKey
        const known = items.some(item => item.connectionId === connectionId)
        if (known && previous !== null && previous !== listKey) {
          registry.refresh(connectionInspectionAtom(connectionId))
        }
      },
      { immediate: true },
    )
  }, [connectionId, registry])
}

function connectionListKey(items: readonly WorkspaceConnection[]): string {
  return items.map(item => [item.connectionId, item.driverId, item.harnessKind].join('\u0000')).join('\u0001')
}

export interface SelectedConnectionInspection {
  /**
   * The inspection of the selected connection, or null when no connection is selected (nothing is read). A refresh
   * keeps the previous facts on screen, and a failed refresh keeps them with a stale error.
   */
  readonly inspection: Remote<WorkspaceConnectionInspection> | null
  /** An inspection of the selected connection is running: its first one or a refresh. */
  readonly pending: boolean
}

/** The inspection of the connection a composer has selected, from the per-connection cache kept for the app session.
 *  Reading a connection starts its inspection once; switching back shows the cached facts at once. `null` reads
 *  nothing, so no inspection starts for a connection that is not selectable. */
export function useSelectedConnectionInspection(connectionId: string | null): SelectedConnectionInspection {
  const result = useAtomValue(inspectionAtom(connectionId))
  return { inspection: connectionId ? remoteOf(result) : null, pending: result.waiting }
}
