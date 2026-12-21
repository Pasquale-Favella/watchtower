import type {
  CheckoutResolverError,
  CreateIsolatedWorktreeRequest,
  RemoveWorktreeRequest,
  ResolvedCheckout,
} from '@watchtower/shared/schemas/checkout'
import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'

export { CheckoutResolverError } from '@watchtower/shared/schemas/checkout'

/** Canonical checkout identity and Git-managed isolation, not a filesystem sandbox.
 * Mutation guards are enforced at admission; external writers remain advisory.
 */
export class CheckoutResolver extends Context.Service<
  CheckoutResolver,
  {
    /** Registration probes checkout-root identity. Identity mode also discovers enclosing repositories.
     * Directory mode verifies only the physical folder.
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
