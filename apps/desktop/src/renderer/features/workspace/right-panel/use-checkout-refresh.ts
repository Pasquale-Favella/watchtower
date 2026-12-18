import { useAtomMount, useAtomSet } from '@effect/atom-react'
import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import * as Atom from 'effect/reactivity/Atom'

import {
  checkoutFocusRefreshAtom,
  checkoutInspectionKey,
  checkoutRunRefreshAtom,
  checkoutRunRefreshKey,
  refreshCheckoutAtom,
} from './checkout-refresh-atoms.js'

const idleAtom = Atom.make(null)

/** Refreshes every inspection read of one checkout: its diff, files and Git status. */
export function useRefreshCheckout(): (scope: CheckoutScope) => void {
  const refresh = useAtomSet(refreshCheckoutAtom)
  return scope => refresh(checkoutInspectionKey(scope))
}

/** While `enabled`, window focus refreshes every checkout, since files may have changed outside the app. */
export function useCheckoutFocusRefresh(enabled: boolean): void {
  useAtomMount(enabled ? checkoutFocusRefreshAtom : idleAtom)
}

/** While mounted, the checkout refreshes after the Task's Runs change status, so a finished Run shows its changes. */
export function useCheckoutRunRefresh(taskId: string | null | undefined, scope: CheckoutScope | null): void {
  useAtomMount(taskId && scope ? checkoutRunRefreshAtom(checkoutRunRefreshKey(taskId, scope)) : idleAtom)
}
