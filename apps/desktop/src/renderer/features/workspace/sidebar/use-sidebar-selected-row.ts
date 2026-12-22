import { useAtomValue } from '@effect/atom-react'
import type { ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'

import { workspaceTaskSlot } from '../workspace-atoms.js'

export interface SidebarSelectedRow {
  readonly delegatedParentId: TaskId | undefined
  /** Null until the selected chat has loaded, so a deleted one is not searched for. */
  readonly rowTaskId: TaskId | null
}

export function useSidebarSelectedRow(projectId: ProjectId | null, taskId: TaskId | null): SidebarSelectedRow {
  const detail = Option.getOrUndefined(AsyncResult.value(useAtomValue(workspaceTaskSlot.resultAtom)))
  if (detail?.task.id !== taskId || detail.task.projectId !== projectId)
    return { delegatedParentId: undefined, rowTaskId: null }
  const delegatedParentId = detail.delegatedFrom?.parentTaskId
  return { delegatedParentId, rowTaskId: delegatedParentId ?? taskId }
}
