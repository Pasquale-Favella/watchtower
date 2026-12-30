import { isHiddenProject } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceProjectReadPage } from '@watchtower/shared/schemas/workspace-store'
import { useMemo, useState } from 'react'

import { remoteData, remoteErrorMessage } from '@/renderer/platform/lib/remote.js'

import type { WorkspaceRequest } from '../lib.js'
import { useNewChatProjects } from '../new-chat/new-chat-hooks.js'

type ProjectItem = WorkspaceProjectReadPage['items'][number]

/** The selected Project is listed even before its page loads. A chat in a hidden Project lists none. */
export function useNewChatProjectPicker(selectedProject: ProjectItem | null, enabled: boolean) {
  const [projectCursor, setProjectCursor] = useState<string | undefined>()
  const [priorProjectPages, setPriorProjectPages] = useState<WorkspaceProjectReadPage['items']>([])
  const projectListRequest = useMemo<WorkspaceRequest<'workspace:listProjects'>>(
    () => ({ options: { limit: 50, ...(projectCursor ? { afterId: projectCursor } : {}) } }),
    [projectCursor],
  )
  const projects = useNewChatProjects(enabled ? projectListRequest : null)
  const projectsPage = remoteData(projects.remote)
  const registeredProjects = useMemo(() => {
    const byId = new Map<string, ProjectItem>()
    for (const candidate of [...priorProjectPages, ...(projectsPage?.items ?? [])]) {
      if (!candidate.isScratch && !isHiddenProject(candidate) && !candidate.archivedAt)
        byId.set(candidate.id, candidate)
    }
    return [...byId.values()]
  }, [priorProjectPages, projectsPage])
  const pickerProjects = useMemo(() => {
    if (
      !selectedProject ||
      selectedProject.isScratch ||
      selectedProject.archivedAt ||
      registeredProjects.some(item => item.id === selectedProject.id)
    )
      return registeredProjects
    return [selectedProject, ...registeredProjects]
  }, [registeredProjects, selectedProject])

  function loadMore(): void {
    const page = projectsPage
    if (!page?.nextAfterId) return
    setPriorProjectPages(current => {
      const byId = new Map(current.map(candidate => [candidate.id, candidate]))
      for (const candidate of page.items) byId.set(candidate.id, candidate)
      return [...byId.values()]
    })
    setProjectCursor(page.nextAfterId)
  }

  return {
    projects: pickerProjects,
    hasMore: Boolean(projectsPage?.nextAfterId),
    error: remoteErrorMessage(projects.remote),
    refresh: projects.refresh,
    loadMore,
  }
}
