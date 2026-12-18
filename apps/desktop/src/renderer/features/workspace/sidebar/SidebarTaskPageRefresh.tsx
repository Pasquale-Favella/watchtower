import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import { useMemo } from 'react'

import { useWorkspaceSidebarTasks, type WorkspaceRequest } from '../hooks.js'
import { SIDEBAR_TASK_PAGE_SIZE } from './sidebar-task-pages.js'

/**
 * Invisible loader that keeps one cursor page of one Project's chats live. The sidebar reads the merged pages from the
 * store (useSidebarTaskPages), so nothing is passed back up.
 */
export function SidebarTaskPageRefresh({
  projectId,
  afterId,
}: {
  readonly projectId: ProjectId
  readonly afterId: string | null
}) {
  const request = useMemo<WorkspaceRequest<'workspace:listTasks'>>(
    () => ({
      projectId,
      options: { ...(afterId ? { afterId } : {}), limit: SIDEBAR_TASK_PAGE_SIZE, includeArchived: true },
    }),
    [afterId, projectId],
  )
  useWorkspaceSidebarTasks(projectId, request)
  return null
}
