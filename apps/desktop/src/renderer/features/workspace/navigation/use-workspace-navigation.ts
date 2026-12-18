import { useAtomSet, useAtomValue } from '@effect/atom-react'
import type { ConversationId, ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import { useCallback, useMemo } from 'react'

import { remoteErrorMessage } from '@/renderer/platform/lib/remote.js'

import { useWorkspaceProject } from '../hooks.js'
import { updateWorkspaceNavigationAtom, workspaceNavigationAtom } from './navigation-atoms.js'

/** Shared selection state used by the global sidebar and Workspace view. */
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

  /** Opens a chat, switching Project when the chat belongs to another one. */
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

/**
 * The remembered Project as views should use it. A Project that fails to load (deleted elsewhere, or the app is
 * reconnecting) counts as no selection; the stored id is left alone, so the user's next choice replaces it and a
 * reconnect brings it back.
 */
export function useSelectedWorkspaceProject(projectId: ProjectId | null) {
  const request = useMemo(() => (projectId ? { projectId } : null), [projectId])
  const query = useWorkspaceProject(request)
  return { projectId: remoteErrorMessage(query) ? null : projectId, query }
}
