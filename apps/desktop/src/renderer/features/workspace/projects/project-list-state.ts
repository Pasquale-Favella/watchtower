import type { WorkspaceProjectReadPage } from '@watchtower/shared/schemas/workspace-store'

type ProjectItem = WorkspaceProjectReadPage['items'][number]

/** Neither the internal No project and Coach projects nor an archived one. */
export function isUserProject(project: ProjectItem): boolean {
  return !project.isScratch && !project.isCoach && !project.archivedAt
}

/**
 * The internal No project and Coach projects and archived ones do not count. An unloaded list (`null`) or a further
 * page claims nothing.
 */
export function hasNoUserProjects(projects: readonly ProjectItem[] | null, hasMore = false): boolean {
  if (projects === null || hasMore) return false
  return !projects.some(isUserProject)
}
