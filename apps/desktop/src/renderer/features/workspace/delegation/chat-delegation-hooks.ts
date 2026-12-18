import { useAtomValue } from '@effect/atom-react'
import type { DelegationRecord } from '@watchtower/shared/schemas/delegation'
import type { ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import { useMemo } from 'react'

import { remoteOf } from '@/renderer/platform/hooks/use-remote-query.js'
import { remoteData } from '@/renderer/platform/lib/remote.js'

import { useWorkspaceTasks } from '../hooks.js'
import { delegationListAtom, emptyDelegationListAtom } from './delegation-atoms.js'

export interface ParentTaskLink {
  readonly title: string
  readonly open: () => void
}

/**
 * Reads the parent from the same Task listing as useDelegatedFrom, which also carries the parent's title. A second
 * Task detail query would compete with the selected Task's detail query, which is one slot per scope.
 */
export function useParentTaskLink(
  projectId: ProjectId | null,
  taskId: TaskId | null,
  openTask?: (taskId: TaskId) => void,
): ParentTaskLink | null {
  const request = useMemo(
    () =>
      projectId && taskId && openTask
        ? { projectId, options: { includeDelegated: true, includeArchived: true, limit: 50 } }
        : null,
    [openTask, projectId, taskId],
  )
  const items = remoteData(useWorkspaceTasks(request))?.items
  const parentTaskId = taskId
    ? items?.find(task => task.id === taskId)?.runtime?.delegatedFrom?.parentTaskId
    : undefined
  const title = items?.find(task => task.id === parentTaskId)?.title ?? 'Parent task'
  return useMemo(
    () => (parentTaskId && openTask ? { title, open: () => openTask(parentTaskId) } : null),
    [openTask, parentTaskId, title],
  )
}

export function useChatDelegationsById(taskId: TaskId | null): ReadonlyMap<string, DelegationRecord> {
  const atom = taskId ? delegationListAtom(taskId) : emptyDelegationListAtom
  const items = remoteData(remoteOf(useAtomValue(atom)))?.items
  return useMemo(() => new Map(items?.map(record => [record.id, record])), [items])
}
