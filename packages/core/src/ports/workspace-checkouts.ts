import type { CheckoutBranches, CheckoutResolverError } from '@watchtower/shared/schemas/checkout'
import type { ProjectId, WorkspaceCheckout, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'

export type WorkspaceCheckoutError = CheckoutResolverError | WorkspaceStoreError

/** Branch and worktree choices for a chat's checkout. */
export class WorkspaceCheckouts extends Context.Service<
  WorkspaceCheckouts,
  {
    readonly branches: (request: {
      readonly projectId: ProjectId
      readonly checkoutId?: WorkspaceCheckoutId | undefined
    }) => Effect.Effect<CheckoutBranches, WorkspaceCheckoutError>
    readonly switchBranch: (request: {
      readonly projectId: ProjectId
      readonly checkoutId: WorkspaceCheckoutId
      readonly branch: string
    }) => Effect.Effect<CheckoutBranches, WorkspaceCheckoutError>
    /** Creates an isolated worktree from a base branch and registers it as a checkout of the Project. The token is
     *  stable per command, so a retried creation names the same branch and folder. */
    readonly createWorktree: (request: {
      readonly commandId: string
      readonly token: string
      readonly checkoutId: WorkspaceCheckoutId
      readonly projectId: ProjectId
      readonly baseBranch: string
    }) => Effect.Effect<WorkspaceCheckout, WorkspaceCheckoutError>
  }
>()('watchtower/core/application/WorkspaceCheckouts') {}
