import type { ProjectId } from '@watchtower/shared/schemas/workspace'

/**
 * One selection for the whole window: a view that asks for nothing would clear another view's read on every render, and
 * the Project would never load. So always ask for any Project, including "No project".
 */
export function openProjectRequest(projectId: ProjectId | null | undefined): { readonly projectId: ProjectId } | null {
  return projectId ? { projectId } : null
}
