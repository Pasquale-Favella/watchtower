import { RegistryContext, useAtomValue } from '@effect/atom-react'
import type {
  WorkspaceConnection,
  WorkspaceConnectionInspection,
  WorkspaceConnectionList,
} from '@watchtower/shared/schemas/workspace-connections'
import type * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import { useContext, useEffect } from 'react'

import { pinWindowAtom, remoteOf } from '@/renderer/platform/hooks/use-remote-query.js'
import { type Remote, remoteData } from '@/renderer/platform/lib/remote.js'

import type { ConnectionReading } from '../model-picker/catalog.js'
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

export function useWorkspaceConnections(): Remote<WorkspaceConnectionList> {
  const registry = useContext(RegistryContext)
  useEffect(() => pinWindowAtom(registry, workspaceConnectionsResult), [registry])
  const result = useAtomValue(workspaceConnectionsResult)
  return remoteOf(result)
}

export interface WorkspaceConnectionCatalog extends ConnectionReading {
  readonly retry: () => void
}

/**
 * Cached per connection for the app session. A failed refresh keeps the previous value with a stale error. An unknown
 * connection reads nothing and stays loading.
 */
export function useWorkspaceConnectionCatalog(connectionId: string): WorkspaceConnectionCatalog {
  const registry = useContext(RegistryContext)
  const items = remoteData(useWorkspaceConnections())?.items ?? null
  const known = items !== null && items.some(item => item.connectionId === connectionId)
  const result = useAtomValue(inspectionAtom(known ? connectionId : null))
  useReinspectOnConnectionListChange(connectionId)
  return {
    inspection: remoteOf(result),
    pending: result.waiting,
    retry: () => {
      if (known) registry.refresh(connectionInspectionAtom(connectionId))
    },
  }
}

/** The first list seen only becomes the baseline. */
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
  /** Null when no connection is selected. A failed refresh keeps the previous facts with a stale error. */
  readonly inspection: Remote<WorkspaceConnectionInspection> | null
  /** The first inspection or a refresh is running. */
  readonly pending: boolean
}

/** Pass `null` for a connection that is not selectable, so no inspection starts. */
export function useSelectedConnectionInspection(connectionId: string | null): SelectedConnectionInspection {
  const result = useAtomValue(inspectionAtom(connectionId))
  return { inspection: connectionId ? remoteOf(result) : null, pending: result.waiting }
}
