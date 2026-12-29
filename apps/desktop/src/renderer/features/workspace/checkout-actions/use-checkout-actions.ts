import { RegistryContext, useAtomValue } from '@effect/atom-react'
import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import * as Cause from 'effect/Cause'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { useContext } from 'react'

import { reportOperation } from '@/renderer/platform/lib/error-toast.js'

import { checkoutInspectionKey } from '../right-panel/checkout-refresh-atoms.js'
import {
  checkoutActionsInFlightAtom,
  checkoutCommitAtom,
  checkoutStageAtom,
  checkoutStatusQueryAtom,
  checkoutUnstageAtom,
  runCheckoutAction,
} from './checkout-actions-atoms.js'

function statusFailure(result: AsyncResult.AsyncResult<unknown, unknown>): string | null {
  if (!AsyncResult.isFailure(result)) return null
  const cause = Cause.squash(result.cause)
  return cause instanceof Error ? cause.message : 'Could not read Git status.'
}

/** `pending` is true while any change of this checkout is in flight. */
export function useCheckoutActions(scope: CheckoutScope) {
  const registry = useContext(RegistryContext)
  const checkoutKey = checkoutInspectionKey(scope)
  const status = useAtomValue(checkoutStatusQueryAtom(checkoutKey))
  const inFlight = useAtomValue(checkoutActionsInFlightAtom(checkoutKey))
  const confirmed = (action: string, change: Promise<unknown>) =>
    reportOperation(`workspace:checkout:${checkoutKey}:${action}`, 'Checkout update failed', change, cause =>
      cause instanceof Error ? cause.message : 'Could not update the checkout.',
    )
  return {
    status: Option.getOrNull(AsyncResult.value(status)),
    error: statusFailure(status),
    pending: inFlight > 0,
    stage: (paths: readonly string[]) =>
      confirmed(`stage:${JSON.stringify(paths)}`, runCheckoutAction(registry, checkoutStageAtom, { ...scope, paths })),
    unstage: (paths: readonly string[]) =>
      confirmed(
        `unstage:${JSON.stringify(paths)}`,
        runCheckoutAction(registry, checkoutUnstageAtom, { ...scope, paths }),
      ),
    commit: (message: string) =>
      confirmed('commit', runCheckoutAction(registry, checkoutCommitAtom, { ...scope, message })),
  }
}
