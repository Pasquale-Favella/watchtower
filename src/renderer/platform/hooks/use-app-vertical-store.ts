import { useAtomSet, useAtomValue } from '@effect/atom-react'
import { useRouterState } from '@tanstack/react-router'
import { useEffect } from 'react'

import {
  appVerticalAtom,
  lastAnalyticsDestinationAtom,
  syncAppVerticalFromRouteAtom,
} from '@/renderer/platform/atoms/app-vertical-atoms.js'
import type { AppVertical } from '@/renderer/platform/navigation.js'
import { navigateToVertical } from '@/renderer/platform/navigation.js'

export function useAppVerticalStore(): {
  readonly vertical: AppVertical
  readonly lastAnalyticsDestination: { readonly to: string; readonly sourceId?: number }
  readonly switchVertical: (vertical: AppVertical) => void
} {
  const vertical = useAtomValue(appVerticalAtom)
  const lastAnalyticsDestination = useAtomValue(lastAnalyticsDestinationAtom)

  return {
    vertical,
    lastAnalyticsDestination,
    switchVertical: next => navigateToVertical(next, lastAnalyticsDestination),
  }
}

/** Synchronize the Atom-owned vertical and return route after Router commits navigation. */
export function useSyncAppVerticalFromRoute(): void {
  const { pathname, search } = useRouterState({ select: state => state.location })
  const syncFromRoute = useAtomSet(syncAppVerticalFromRouteAtom)
  const sourceId = typeof search.sourceId === 'number' ? search.sourceId : undefined

  useEffect(() => {
    syncFromRoute({ pathname, ...(sourceId === undefined ? {} : { sourceId }) })
  }, [pathname, sourceId, syncFromRoute])
}
