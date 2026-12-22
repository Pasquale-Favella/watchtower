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

export function useRefreshCheckout(): (scope: CheckoutScope) => void {
  const refresh = useAtomSet(refreshCheckoutAtom)
  return scope => refresh(checkoutInspectionKey(scope))
}

export function useCheckoutFocusRefresh(enabled: boolean): void {
  useAtomMount(enabled ? checkoutFocusRefreshAtom : idleAtom)
}

export function useCheckoutRunRefresh(taskId: string | null | undefined, scope: CheckoutScope | null): void {
  useAtomMount(taskId && scope ? checkoutRunRefreshAtom(checkoutRunRefreshKey(taskId, scope)) : idleAtom)
}
