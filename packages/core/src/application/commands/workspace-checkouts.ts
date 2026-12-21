import { CheckoutResolverError } from '@watchtower/shared/schemas/checkout'
import type { ProjectId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Path from 'effect/Path'

import { CheckoutBranches } from '../../ports/checkout-branches.js'
import { CheckoutResolver } from '../../ports/checkout-resolver.js'
import { WorkspaceCheckouts } from '../../ports/workspace-checkouts.js'
import { WorkspaceStore } from '../../ports/workspace-store.js'

/** Branches created for new worktrees are named `watchtower/<token>`. */
export const WORKTREE_BRANCH_PREFIX = 'watchtower'

/** Folder name for a repository's worktrees. Keeps letters, digits, dots, dashes and underscores. */
export function worktreeRepositoryFolder(name: string): string {
  const folder = name
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+|-+$/g, '')
  return folder.slice(0, 64) || 'repository'
}

/** Branch and worktree choices for a chat. New worktrees go under `worktreesDirectory/<repository>/`. */
export const WorkspaceCheckoutsLive = (worktreesDirectory: string) =>
  Layer.effect(
    WorkspaceCheckouts,
    Effect.gen(function* () {
      const store = yield* WorkspaceStore
      const resolver = yield* CheckoutResolver
      const git = yield* CheckoutBranches
      const path = yield* Path.Path

      const activeCheckout = Effect.fnUntraced(function* (
        projectId: ProjectId,
        checkoutId: WorkspaceCheckoutId | undefined,
      ) {
        const detail = yield* store.getProject(projectId)
        if (detail.project.archivedAt)
          return yield* new WorkspaceStoreError({ code: 'not-found', message: 'Project is archived' })
        const checkout = [detail.mainCheckout, ...detail.otherCheckouts].find(
          item => item.id === (checkoutId ?? detail.mainCheckout.id) && !item.archivedAt,
        )
        if (!checkout) return yield* new WorkspaceStoreError({ code: 'not-found', message: 'Checkout was not found' })
        if (detail.mainCheckout.kind === 'directory')
          return yield* new CheckoutResolverError({
            code: 'not-a-repository',
            message: 'This folder is not a Git repository.',
          })
        return { detail, checkout }
      })

      const branches = Effect.fn('WorkspaceCheckouts.branches')(function* (request: {
        readonly projectId: ProjectId
        readonly checkoutId?: WorkspaceCheckoutId | undefined
      }) {
        const { checkout } = yield* activeCheckout(request.projectId, request.checkoutId)
        return yield* git.list(checkout.path)
      })

      const switchBranch = Effect.fn('WorkspaceCheckouts.switchBranch')(function* (request: {
        readonly projectId: ProjectId
        readonly checkoutId: WorkspaceCheckoutId
        readonly branch: string
      }) {
        const { checkout } = yield* activeCheckout(request.projectId, request.checkoutId)
        return yield* git.switchBranch({ checkoutPath: checkout.path, branch: request.branch })
      })

      const createWorktree = Effect.fn('WorkspaceCheckouts.createWorktree')(function* (request: {
        readonly commandId: string
        readonly token: string
        readonly checkoutId: WorkspaceCheckoutId
        readonly projectId: ProjectId
        readonly baseBranch: string
      }) {
        const { detail } = yield* activeCheckout(request.projectId, undefined)
        const token = request.token
        const branch = `${WORKTREE_BRANCH_PREFIX}/${token}`
        const target = path.join(
          worktreesDirectory,
          worktreeRepositoryFolder(path.basename(detail.mainCheckout.path)),
          `${WORKTREE_BRANCH_PREFIX}-${token}`,
        )
        // A retry after the worktree was made but before it was registered reuses it instead of failing.
        const existing = yield* resolver.resolve(target).pipe(Effect.option)
        const main = yield* resolver.resolve(detail.mainCheckout.path)
        const reusable =
          existing._tag === 'Some' &&
          existing.value.kind === 'worktree' &&
          existing.value.branch === branch &&
          existing.value.repositoryIdentity === main.repositoryIdentity
        const created = reusable
          ? existing.value
          : yield* resolver.createIsolatedWorktree({
              repositoryPath: detail.mainCheckout.path,
              worktreePath: target,
              branch,
              baseRevision: request.baseBranch,
            })
        if (created.kind !== 'worktree')
          return yield* new CheckoutResolverError({
            code: 'worktree-conflict',
            message: 'Git did not create an isolated worktree',
          })
        const receipt = yield* store.registerCheckout({
          commandId: request.commandId,
          checkout: {
            id: request.checkoutId,
            projectId: request.projectId,
            kind: 'worktree',
            path: created.canonicalPath,
            branch,
            createdAt: DateTime.formatIso(yield* DateTime.now),
          },
        })
        return receipt.checkout
      })

      return WorkspaceCheckouts.of({ branches, switchBranch, createWorktree })
    }),
  )
