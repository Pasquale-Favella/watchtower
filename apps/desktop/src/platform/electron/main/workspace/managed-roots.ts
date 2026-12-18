import { isAbsolute, relative, sep } from 'node:path'

import { SCRATCH_PROJECT_ID } from '@watchtower/core/application/commands/scratch-checkouts'
import { CheckoutInspection, CheckoutInspectionError } from '@watchtower/core/ports/checkout-inspection'
import { CheckoutResolverError } from '@watchtower/core/ports/checkout-resolver'
import { WorkspaceCheckouts } from '@watchtower/core/ports/workspace-checkouts'
import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceProjectDetail } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'

import { COACH_PROJECT_ID } from '@/platform/electron/main/workspace/coach-project.js'

/** No project and Coach work in plain managed folders. Git never runs below their roots, even when a legacy
 *  Git-backed folder still has a repository. */
const MANAGED_ROOTS = [
  {
    projectId: SCRATCH_PROJECT_ID,
    managed: (detail: WorkspaceProjectDetail) => detail.project.isScratch,
    name: 'No project',
  },
  {
    projectId: COACH_PROJECT_ID,
    managed: (detail: WorkspaceProjectDetail) => detail.project.isCoach,
    name: 'Coach',
  },
] as const

/** Whether `path` is `root` or below it. */
export function isWithinRoot(root: string, path: string): boolean {
  const fromRoot = relative(root, path)
  return fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot)
}

/** Checkout inspection that refuses the Git reads (diff, patch, branches, commits) below a managed root. */
export function withoutManagedRootGit(
  store: WorkspaceStore['Service'],
  inspection: CheckoutInspection['Service'],
): CheckoutInspection['Service'] {
  const gitOnly = <A>(path: string, inspect: Effect.Effect<A, CheckoutInspectionError>) =>
    Effect.gen(function* () {
      for (const { projectId, managed, name } of MANAGED_ROOTS) {
        const detail = yield* store
          .getProject(projectId, { limit: 1 })
          .pipe(
            Effect.catch(error =>
              error.code === 'not-found'
                ? Effect.succeed(null)
                : Effect.fail(
                    new CheckoutInspectionError({ code: 'unavailable', message: `Cannot check the ${name} root.` }),
                  ),
            ),
          )
        if (detail && managed(detail) && isWithinRoot(detail.mainCheckout.path, path))
          return yield* new CheckoutInspectionError({
            code: 'not-repository',
            message: `Git inspection is unavailable for ${name}.`,
          })
      }
      return yield* inspect
    })
  return CheckoutInspection.of({
    ...inspection,
    diffPreview: (path, source) => gitOnly(path, inspection.diffPreview(path, source)),
    filePatch: (path, request) => gitOnly(path, inspection.filePatch(path, request)),
    branches: path => gitOnly(path, inspection.branches(path)),
    commits: path => gitOnly(path, inspection.commits(path)),
  })
}

/** The refusal for a Git operation on No project or Coach, or null for any other Project. */
export function managedProjectGitRefusal(projectId: ProjectId): CheckoutResolverError | null {
  return projectId === SCRATCH_PROJECT_ID || projectId === COACH_PROJECT_ID
    ? new CheckoutResolverError({
        code: 'not-a-repository',
        message: `Git is unavailable for ${projectId === COACH_PROJECT_ID ? 'Coach' : 'No project'}.`,
      })
    : null
}

/** Workspace checkouts that refuse branches, branch switches and worktrees for No project and Coach. */
export function withoutManagedProjectGit(checkouts: WorkspaceCheckouts['Service']): WorkspaceCheckouts['Service'] {
  return WorkspaceCheckouts.of({
    branches: request => {
      const refused = managedProjectGitRefusal(request.projectId)
      return refused ? Effect.fail(refused) : checkouts.branches(request)
    },
    switchBranch: request => {
      const refused = managedProjectGitRefusal(request.projectId)
      return refused ? Effect.fail(refused) : checkouts.switchBranch(request)
    },
    createWorktree: request => {
      const refused = managedProjectGitRefusal(request.projectId)
      return refused ? Effect.fail(refused) : checkouts.createWorktree(request)
    },
  })
}
