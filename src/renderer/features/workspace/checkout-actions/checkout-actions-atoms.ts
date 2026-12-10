import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'

import { runtime as windowRuntime } from '@/renderer/platform/renderer-runtime.js'
import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'
import type { CheckoutScope } from '@/shared/schemas/checkout-inspection.js'

import {
  CHECKOUT_INSPECTION_KEY,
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
