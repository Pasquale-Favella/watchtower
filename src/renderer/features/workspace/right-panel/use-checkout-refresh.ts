import { useAtomMount, useAtomSet, useAtomValue } from '@effect/atom-react'
import * as Atom from 'effect/reactivity/Atom'

import type { CheckoutScope } from '@/shared/schemas/checkout-inspection.js'

import {
  checkoutFocusRefreshAtom,
  checkoutInspectionKey,
  checkoutRevisionAtom,
  checkoutRunRefreshAtom,
  checkoutRunRefreshKey,
  refreshCheckoutAtom,
} from './checkout-refresh-atoms.js'

const idleAtom = Atom.make(null)

/** The checkout's inspection revision: reads made for an older revision are refreshed in the background. */
export function useCheckoutRevision(scope: CheckoutScope): number {
  return useAtomValue(checkoutRevisionAtom(checkoutInspectionKey(scope)))
}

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
