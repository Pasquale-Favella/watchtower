import { useWorkspaceQuery } from '../hooks.js'
import { allProjectsRequest, allProjectsSlot } from './all-projects-atoms.js'

export const useAllProjects = () => useWorkspaceQuery(allProjectsSlot, allProjectsRequest)

export function useProjectName(projectId: string | undefined): string {
  const projects = useAllProjects()
  switch (projects._tag) {
    case 'Loading':
      return ''
    case 'Failed':
      return 'Project name unavailable'
    case 'Ready':
      return projects.data.find(project => project.id === projectId)?.name ?? 'Unknown project'
  }
}
