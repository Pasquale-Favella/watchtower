import type {
  CheckoutResolverError,
  CreateIsolatedWorktreeRequest,
  RemoveWorktreeRequest,
  ResolvedCheckout,
} from '@watchtower/shared/schemas/checkout'
import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'

export { CheckoutResolverError } from '@watchtower/shared/schemas/checkout'

/** Identity, not a sandbox: external writers can still change the checkout. */
export class CheckoutResolver extends Context.Service<
  CheckoutResolver,
  {
    /**
     * `registration` accepts only a checkout root, `identity` also finds the enclosing repository,
     * `directory` checks only the folder.
     */
    readonly resolve: (
      path: string,
      mode?: 'registration' | 'identity' | 'directory',
    ) => Effect.Effect<ResolvedCheckout, CheckoutResolverError>
    readonly createIsolatedWorktree: (
      request: CreateIsolatedWorktreeRequest,
    ) => Effect.Effect<ResolvedCheckout, CheckoutResolverError>
    readonly removeWorktree: (request: RemoveWorktreeRequest) => Effect.Effect<void, CheckoutResolverError>
  }
>()('watchtower/core/CheckoutResolver') {}
