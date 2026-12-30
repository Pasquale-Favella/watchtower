import { isHiddenProject } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceProjectReadPage } from '@watchtower/shared/schemas/workspace-store'

type ProjectItem = WorkspaceProjectReadPage['items'][number]

/**
 * No project, hidden projects and archived ones do not count. An unloaded list (`null`) or a further
 * page claims nothing.
 */
export function hasNoUserProjects(projects: readonly ProjectItem[] | null, hasMore = false): boolean {
  if (projects === null || hasMore) return false
  return !projects.some(project => !project.isScratch && !isHiddenProject(project) && !project.archivedAt)
}
