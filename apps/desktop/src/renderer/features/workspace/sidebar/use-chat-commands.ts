import type { TaskId } from '@watchtower/shared/schemas/workspace'

import { dismissErrorToast, showErrorToast, showSuccessToast } from '@/renderer/platform/lib/error-toast.js'

import { useSetTaskArchived } from '../hooks.js'
import { SIDEBAR_TASK_COPY_NOTICE, type SidebarTaskCopyAction } from './sidebar-task-menu.js'
import type { SidebarTask } from './sidebar-task-pages.js'

export type ChatCommandTarget = Pick<SidebarTask, 'id' | 'title' | 'status'>

export async function copyChatText(taskId: TaskId, action: SidebarTaskCopyAction, text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    showSuccessToast(`workspace:copy-chat:${taskId}`, SIDEBAR_TASK_COPY_NOTICE[action])
  } catch (cause) {
    showErrorToast(
      `workspace:copy-chat:${taskId}`,
      "Couldn't copy to the clipboard",
      cause instanceof Error ? cause.message : 'The clipboard is unavailable.',
    )
  }
}

/** Resolves true when the chat changed; a failure is raised as a toast. */
export function useToggleChatArchived() {
  const setTaskArchived = useSetTaskArchived()
  const toggleArchived = async (task: ChatCommandTarget): Promise<boolean> => {
    const archived = task.status === 'archived'
    try {
      await setTaskArchived.execute({ taskId: task.id, archived: !archived })
      dismissErrorToast(`workspace:archive:${task.id}`)
      return true
    } catch (cause) {
      showErrorToast(
        `workspace:archive:${task.id}`,
        archived ? "Couldn't unarchive chat" : "Couldn't archive chat",
        cause instanceof Error ? cause.message : 'Could not update chat archive status.',
      )
      return false
    }
  }
  return { toggleArchived, pending: setTaskArchived.pending }
}
