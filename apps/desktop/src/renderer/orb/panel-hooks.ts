import { useAtomSet, useAtomValue } from '@effect/atom-react'
import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'
import { useEffect } from 'react'

import { orbControls } from '@/renderer/orb/native-shell'
import { loadOrbOverviewAtom, orbRecentSlot, orbTodaySlot } from '@/renderer/orb/panel-atoms'
import { PanelRoleClient } from '@/renderer/orb/panel-role-client'
import { panelEventsReadyAtom, subscribeToOrbPanel } from '@/renderer/orb/panel-wiring'
import { placementAtom, requestPlacementAtom, syncPlacementAtom } from '@/renderer/orb/placement-atoms'
import { pinWindowAtom } from '@/renderer/platform/hooks/use-remote-query'
import { registry, runtime } from '@/renderer/platform/renderer-runtime'

const panelBootstrapAtom = PanelRoleClient.runtime.atom(get => {
  get.addFinalizer(subscribeToOrbPanel(get.registry))
  pinWindowAtom(get.registry, orbTodaySlot.resultAtom)
  pinWindowAtom(get.registry, orbRecentSlot.resultAtom)
  return Effect.gen(function* () {
    yield* Stream.runDrain(
      get.stream(panelEventsReadyAtom).pipe(
        Stream.filter(state => state === 'ready' || state === 'failed'),
        Stream.take(1),
      ),
    )
    yield* Effect.all(
      [Effect.ignore(get.setResult(syncPlacementAtom, undefined)), get.setResult(loadOrbOverviewAtom, undefined)],
      { concurrency: 'unbounded' },
    )
    yield* Effect.sync(() => orbControls.panelDataReady())
    return yield* Effect.never
  })
})

export function useOrbPanelBootstrap(): void {
  useEffect(() => {
    pinWindowAtom(registry, panelBootstrapAtom)
  }, [])
}

export function useOrbPanelAppStore() {
  const expanded = useAtomValue(placementAtom).expanded
  const request = useAtomSet(requestPlacementAtom)

  // On the window, because a focused button that is disabled or removed leaves the focus outside the panel.
  useEffect(() => {
    if (!expanded) return
    const fold = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) request('fold')
    }
    window.addEventListener('keydown', fold)
    return () => window.removeEventListener('keydown', fold)
  }, [expanded, request])

  return { expanded, panelPainted: orbControls.panelPainted }
}
