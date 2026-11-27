import { RegistryContext, useAtomValue } from '@effect/atom-react'
import type * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import { useContext, useEffect, useRef, useState } from 'react'

import { pinWindowAtom, querySnapshot } from '@/renderer/stores/hooks/use-remote-query.js'
import type { WorkspaceConnection, WorkspaceConnectionInspection } from '@/shared/schemas/workspace-connections.js'

import {
  connectionInspectionAtom,
  idleConnectionInspectionAtom,
  workspaceConnectionsQueryAtom,
} from './connection-atoms.js'
import { readInspection } from './model-picker/inspection-family.js'

const workspaceConnectionsResult = Atom.keepAlive(Atom.readable(get => get(workspaceConnectionsQueryAtom)))

type InspectionAtom = Atom.Atom<AsyncResult.AsyncResult<WorkspaceConnectionInspection, unknown>>

function inspectionAtom(connectionId: string | null): InspectionAtom {
  return connectionId ? connectionInspectionAtom(connectionId) : idleConnectionInspectionAtom
}

/** Reads the inert detected catalog without opening Workspace storage. */
export function useWorkspaceConnections() {
  const registry = useContext(RegistryContext)
  useEffect(() => pinWindowAtom(registry, workspaceConnectionsResult), [registry])
  const result = useAtomValue(workspaceConnectionsResult)
  return querySnapshot(result)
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
  const items = useWorkspaceConnections().data?.items ?? null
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
        const items = querySnapshot(result).data?.items ?? null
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

/** Caller-local inspection of the connection named by the last `execute`. Re-executing the same connection refreshes
 *  it. Choosing another connection reuses its cached inspection when there is one. */
export function useInspectWorkspaceConnection() {
  const registry = useContext(RegistryContext)
  const [focus, setFocus] = useState<string | null>(null)
  const requestedConnection = useRef<string | null>(null)
  const result = useAtomValue(inspectionAtom(focus))
  const reading = readInspection(result)
  return {
    execute: (input: { readonly connectionId: string }): Promise<void> => {
      if (requestedConnection.current === input.connectionId) {
        registry.refresh(connectionInspectionAtom(input.connectionId))
      } else {
        requestedConnection.current = input.connectionId
        setFocus(input.connectionId)
      }
      return Promise.resolve()
    },
    pending: reading.pending,
    data: reading.value,
    error: querySnapshot(result).error,
  }
}
