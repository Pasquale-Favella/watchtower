import { CheckoutActions } from '@watchtower/core/ports/checkout-actions'
import {
  CheckoutActionError,
  checkoutActionMessages,
  CheckoutActionsRpcGroup,
} from '@watchtower/shared/rpc/checkout-actions'
import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'

const unavailable = () => new CheckoutActionError({ code: 'unavailable', message: checkoutActionMessages.unavailable })

/** CheckoutActions already fails with the wire error; only defects are logged, and they cross as `unavailable`. */
const guard = rpcBoundary({
  op: 'rpc.checkout-actions',
  expected: (error: CheckoutActionError) => error,
  unexpected: unavailable,
}).effect

export function checkoutActionsHandlers<R>(options: {
  readonly resolveCheckoutPath: (scope: CheckoutScope) => Effect.Effect<string, unknown, R>
}) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const actions = yield* CheckoutActions
      // An unresolvable checkout is an expected outcome (the Task or Project is gone), not a defect.
      const root = (scope: CheckoutScope) => options.resolveCheckoutPath(scope).pipe(Effect.mapError(unavailable))
      return CheckoutActionsRpcGroup.toLayer({
        'checkout:gitStatus': request => guard(Effect.flatMap(root(request), actions.status)),
        'checkout:stage': request => guard(Effect.flatMap(root(request), path => actions.stage(path, request.paths))),
        'checkout:unstage': request =>
          guard(Effect.flatMap(root(request), path => actions.unstage(path, request.paths))),
        'checkout:commit': request =>
          guard(Effect.flatMap(root(request), path => actions.commit(path, request.message))),
      })
    }),
  )
}
