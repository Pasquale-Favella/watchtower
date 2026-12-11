import { RegistryContext } from '@effect/atom-react'
import type * as Atom from 'effect/reactivity/Atom'
import { useContext, useLayoutEffect, useMemo } from 'react'

import * as workspace from '../workspace-atoms.js'

const mutableQueries = [
  'workspaceStatusSlot',
  'workspaceProjectsSlot',
  'workspaceProjectSlot',
  'workspaceTasksSlot',
  'workspaceTaskSlot',
  'workspaceTaskSnapshotSlot',
  'workspaceNativeAgentSessionsSlot',
  'workspaceRequestsSlot',
  'workspaceRequestResponsesSlot',
  'workspaceSteerIntentsSlot',
  'workspaceFollowUpsSlot',
] as const
/** Reread when the window comes back instead of on every poll; see the workspace atoms. */
const returnQueries = ['workspaceBranchesSlot'] as const
const scopedQueries = [...mutableQueries, ...returnQueries]
/** Each embedded conversation selects its own reads while using the window's event subscription. */
export function useSideChatQueryScope(): ReadonlyMap<object, object> {
  const registry = useContext(RegistryContext)
  const scoped = useMemo(() => workspace.createWorkspaceAtoms(), [])
  useLayoutEffect(() => {
    const release = workspace.registerScopedWorkspaceQueries(
      mutableQueries.map(name => scoped[name]),
      returnQueries.map(name => scoped[name]),
    )
    return () => {
      release()
      for (const name of scopedQueries) registry.set(scoped[name].resetAtom as Atom.Writable<unknown, void>, undefined)
    }
  }, [registry, scoped])
  return useMemo(() => new Map<object, object>(scopedQueries.map(name => [workspace[name], scoped[name]])), [scoped])
}
