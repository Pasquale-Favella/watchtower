import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { runIsolatedCommand } from '@/renderer/platform/atoms/rpc-command.js'
import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'
import { runtime as windowRuntime } from '@/renderer/platform/renderer-runtime.js'

import {
  CHECKOUT_INSPECTION_KEY,
  checkoutInspectionKey,
  parseCheckoutInspectionKey,
  runCheckoutCommand,
} from '../right-panel/checkout-refresh-atoms.js'

const runtime = ApplicationClient.runtime.factory(get =>
  Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer),
)

/** One checkout's Git status, keyed by its inspection key; it rereads whenever the checkout is refreshed. */
export const checkoutStatusQueryAtom = Atom.family((checkoutKey: string) =>
  windowRuntime.withReactivity([CHECKOUT_INSPECTION_KEY, checkoutKey])(
    runtime.atom(
      Effect.flatMap(ApplicationClient, client =>
        client('checkout:gitStatus', parseCheckoutInspectionKey(checkoutKey)),
      ),
    ),
  ),
)

/** Each change refreshes the checkout it changed once it succeeds. */
export const checkoutStageAtom = () =>
  runtime.fn<CheckoutScope & { readonly paths: readonly string[] }>()(
    request =>
      runCheckoutCommand(
        request,
        Effect.flatMap(ApplicationClient, client => client('checkout:stage', request)),
      ),
    { concurrent: true },
  )
export const checkoutUnstageAtom = () =>
  runtime.fn<CheckoutScope & { readonly paths: readonly string[] }>()(
    request =>
      runCheckoutCommand(
        request,
        Effect.flatMap(ApplicationClient, client => client('checkout:unstage', request)),
      ),
    { concurrent: true },
  )
export const checkoutCommitAtom = () =>
  runtime.fn<CheckoutScope & { readonly message: string }>()(
    request =>
      runCheckoutCommand(
        request,
        Effect.flatMap(ApplicationClient, client => client('checkout:commit', request)),
      ),
    { concurrent: true },
  )

/** How many stage, unstage and commit runs are in flight for one checkout, keyed by its inspection key. */
export const checkoutActionsInFlightAtom = Atom.family((checkoutKey: string) =>
  Atom.keepAlive(Atom.make(0)).pipe(Atom.withLabel(`checkout-actions-in-flight:${checkoutKey}`)),
)

/**
 * Runs one checkout change on its own single-use atom (so concurrent changes never resolve with each other's result),
 * counted in the checkout's in-flight count while it runs.
 */
export function runCheckoutAction<Arg extends CheckoutScope, Success, Failure>(
  registry: AtomRegistry.AtomRegistry,
  create: () => Atom.AtomResultFn<Arg, Success, Failure>,
  arg: Arg,
): Promise<Success> {
  const inFlight = checkoutActionsInFlightAtom(checkoutInspectionKey(arg))
  registry.update(inFlight, count => count + 1)
  return runIsolatedCommand(registry, create, arg).finally(() => {
    registry.update(inFlight, count => count - 1)
  })
}
