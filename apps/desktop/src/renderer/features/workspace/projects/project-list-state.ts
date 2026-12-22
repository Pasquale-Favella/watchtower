import type { WorkspaceProjectReadPage } from '@watchtower/shared/schemas/workspace-store'

type ProjectItem = WorkspaceProjectReadPage['items'][number]

/**
 * The internal No project and Coach projects and archived ones do not count. An unloaded list (`null`) or a further
 * page claims nothing.
 */
export function hasNoUserProjects(projects: readonly ProjectItem[] | null, hasMore = false): boolean {
  if (projects === null || hasMore) return false
  return !projects.some(project => !project.isScratch && !project.isCoach && !project.archivedAt)
}
