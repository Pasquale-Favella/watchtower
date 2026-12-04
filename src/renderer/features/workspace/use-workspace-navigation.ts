import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import { useCallback, useContext, useEffect, useMemo } from 'react'

import type { ConversationId, ProjectId, TaskId } from '@/shared/schemas/workspace.js'

import { useWorkspaceProject } from './hooks.js'
import {
  hydrateWorkspaceNavigation,
  updateWorkspaceNavigationAtom,
  workspaceNavigationAtom,
} from './navigation-atoms.js'

function browserStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

/** Shared selection state used by the global sidebar and Workspace view. */
export function useWorkspaceNavigation() {
  const registry = useContext(RegistryContext)
  const navigation = useAtomValue(workspaceNavigationAtom)
  const update = useAtomSet(updateWorkspaceNavigationAtom)

  useEffect(() => {
    hydrateWorkspaceNavigation(registry, browserStorage())
  }, [registry])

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
  return { projectId: query.error ? null : projectId, query }
}
