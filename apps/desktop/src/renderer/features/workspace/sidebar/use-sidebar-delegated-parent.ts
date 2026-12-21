import { useAtomValue } from '@effect/atom-react'
import type { ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'

import { workspaceTaskSlot } from '../workspace-atoms.js'

export function useSidebarDelegatedParent(projectId: ProjectId | null, taskId: TaskId | null): TaskId | undefined {
  const detail = Option.getOrUndefined(AsyncResult.value(useAtomValue(workspaceTaskSlot.resultAtom)))
  if (detail?.task.id === taskId && detail.task.projectId === projectId) return detail.delegatedFrom?.parentTaskId
  return undefined
}
