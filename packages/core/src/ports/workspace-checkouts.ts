import type { CheckoutBranches, CheckoutResolverError } from '@watchtower/shared/schemas/checkout'
import type { ProjectId, WorkspaceCheckout, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'

export type WorkspaceCheckoutError = CheckoutResolverError | WorkspaceStoreError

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
    /** `token` is stable per command, so a retry names the same branch and folder. */
    readonly createWorktree: (request: {
      readonly commandId: string
      readonly token: string
      readonly checkoutId: WorkspaceCheckoutId
      readonly projectId: ProjectId
      readonly baseBranch: string
    }) => Effect.Effect<WorkspaceCheckout, WorkspaceCheckoutError>
  }
>()('watchtower/core/application/WorkspaceCheckouts') {}
