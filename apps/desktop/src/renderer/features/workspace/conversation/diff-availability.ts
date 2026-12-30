import { isHiddenProject, type WorkspaceCheckout } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceProjectDetail } from '@watchtower/shared/schemas/workspace-store'

/**
 * Only a Git checkout can be compared. A legacy Coach folder may still have a repository, which is never used. True
 * until the Project has loaded, so a Diff tab already open is never closed by a load.
 */
export function isDiffAvailable(
  detail: Pick<WorkspaceProjectDetail, 'project' | 'mainCheckout'> | null | undefined,
  checkout?: Pick<WorkspaceCheckout, 'kind'> | null,
): boolean {
  if (!detail) return true
  if (detail.project.isScratch || isHiddenProject(detail.project)) return false
  return (checkout ?? detail.mainCheckout).kind !== 'directory'
}
