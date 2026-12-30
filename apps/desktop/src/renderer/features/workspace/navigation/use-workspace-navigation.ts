import { useAtomSet, useAtomValue } from '@effect/atom-react'
import type { ConversationId, ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import { useCallback, useMemo } from 'react'

import { remoteErrorMessage } from '@/renderer/platform/lib/remote.js'

import { useWorkspaceProject } from '../hooks.js'
import { selectChatOnMachineAtom, updateWorkspaceNavigationAtom, workspaceNavigationAtom } from './navigation-atoms.js'

export function useWorkspaceNavigation() {
  const navigation = useAtomValue(workspaceNavigationAtom)
  const update = useAtomSet(updateWorkspaceNavigationAtom)

  const selectProject = useCallback(
    (projectId: ProjectId | null) => update({ projectId, taskId: null, conversationId: null }),
    [update],
  )
  const selectTask = useCallback((taskId: TaskId | null) => update({ taskId, conversationId: null }), [update])
  const selectConversation = useCallback(
    (conversationId: ConversationId | null) => update({ conversationId }),
    [update],
  )

  /** Switches Project when the chat belongs to another one. */
  const openChat = useCallback(
    (chat: {
      readonly projectId: ProjectId
      readonly taskId: TaskId
      readonly conversationId?: ConversationId | null
    }) => update({ projectId: chat.projectId, taskId: chat.taskId, conversationId: chat.conversationId ?? null }),
    [update],
  )

  return { navigation, selectProject, selectTask, selectConversation, openChat }
}

export function useSelectChatOnMachine() {
  return useAtomSet(selectChatOnMachineAtom)
}

/**
 * A Project that fails to load counts as no selection, but the stored id stays: a reconnect brings it back, or the
 * user's next choice replaces it.
 */
export function useSelectedWorkspaceProject(projectId: ProjectId | null) {
  const request = useMemo(() => (projectId ? { projectId } : null), [projectId])
  const query = useWorkspaceProject(request)
  return { projectId: remoteErrorMessage(query) ? null : projectId, query }
}
