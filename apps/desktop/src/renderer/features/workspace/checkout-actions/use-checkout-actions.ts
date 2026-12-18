import { RegistryContext, useAtomValue } from '@effect/atom-react'
import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import * as Cause from 'effect/Cause'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { useContext } from 'react'

import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'

import { checkoutInspectionKey } from '../right-panel/checkout-refresh-atoms.js'
import {
  checkoutActionsInFlightAtom,
  checkoutCommitAtom,
  checkoutStageAtom,
  checkoutStatusQueryAtom,
  checkoutUnstageAtom,
  runCheckoutAction,
} from './checkout-actions-atoms.js'

/** One toast slot for stage, unstage and commit, so a repeated failure updates the visible toast. */
const CHECKOUT_ACTION_TOAST_ID = 'workspace:checkout:action'

function statusFailure(result: AsyncResult.AsyncResult<unknown, unknown>): string | null {
  if (!AsyncResult.isFailure(result)) return null
  const cause = Cause.squash(result.cause)
  return cause instanceof Error ? cause.message : 'Could not read Git status.'
}

/** Resolves true once a change is confirmed; a failure shows the shared toast and resolves false. */
function confirmed(change: Promise<unknown>): Promise<boolean> {
  return change.then(
    () => true,
    (cause: unknown) => {
      showErrorToast(
        CHECKOUT_ACTION_TOAST_ID,
        'Checkout update failed',
        cause instanceof Error ? cause.message : 'Could not update the checkout.',
      )
      return false
    },
  )
}

/**
 * The checkout's Git status and the changes that stage, unstage and commit. `pending` is true while any change of this
 * checkout is in flight; a confirmed change refreshes the checkout.
 */
export function useCheckoutActions(scope: CheckoutScope) {
  const registry = useContext(RegistryContext)
  const checkoutKey = checkoutInspectionKey(scope)
  const status = useAtomValue(checkoutStatusQueryAtom(checkoutKey))
  const inFlight = useAtomValue(checkoutActionsInFlightAtom(checkoutKey))
  return {
    status: Option.getOrNull(AsyncResult.value(status)),
    error: statusFailure(status),
    pending: inFlight > 0,
    stage: (paths: readonly string[]) => confirmed(runCheckoutAction(registry, checkoutStageAtom, { ...scope, paths })),
    unstage: (paths: readonly string[]) =>
      confirmed(runCheckoutAction(registry, checkoutUnstageAtom, { ...scope, paths })),
    commit: (message: string) => confirmed(runCheckoutAction(registry, checkoutCommitAtom, { ...scope, message })),
  }
}
