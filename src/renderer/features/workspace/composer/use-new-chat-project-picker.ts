import { useMemo, useState } from 'react'

import type { WorkspaceProjectReadPage } from '@/shared/schemas/workspace-store.js'

import type { WorkspaceRequest } from '../lib.js'
import { useNewChatProjects } from '../new-chat/new-chat-hooks.js'

type ProjectItem = WorkspaceProjectReadPage['items'][number]

/**
 * The Projects a new chat can pick, paged 50 at a time; loaded pages are kept as more load. The selected Project is
 * listed even before its page loads. A Coach chat lists none.
 */
export function useNewChatProjectPicker(selectedProject: ProjectItem | null, enabled: boolean) {
  const [projectCursor, setProjectCursor] = useState<string | undefined>()
  const [priorProjectPages, setPriorProjectPages] = useState<WorkspaceProjectReadPage['items']>([])
  const projectListRequest = useMemo<WorkspaceRequest<'workspace:listProjects'>>(
    () => ({ options: { limit: 50, ...(projectCursor ? { afterId: projectCursor } : {}) } }),
    [projectCursor],
  )
  const projects = useNewChatProjects(enabled ? projectListRequest : null)
  const registeredProjects = useMemo(() => {
    const byId = new Map<string, ProjectItem>()
    for (const candidate of [...priorProjectPages, ...(projects.data?.items ?? [])]) {
      if (!candidate.isScratch && !candidate.isCoach && !candidate.archivedAt) byId.set(candidate.id, candidate)
    }
    return [...byId.values()]
  }, [priorProjectPages, projects.data])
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
    const page = projects.data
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
    hasMore: Boolean(projects.data?.nextAfterId),
    error: projects.error,
    refresh: projects.refresh,
    loadMore,
  }
}
