import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import { useEffect } from 'react'

import { registerAppLifecycleHandlers } from '@/renderer/app/lifecycle-handlers'
import { coachSkillDetectionSlot } from '@/renderer/features/coach-skills/skill-detection-atoms.js'
import { mountSettingsCapabilityWorkflow } from '@/renderer/features/settings/capability-atoms'
import { preferencesAtom } from '@/renderer/platform/atoms/preferences-atoms'
import {
  type AppLifecycleReadiness,
  appLifecycleReadinessAtom,
  appRpcLifecycleAtom,
} from '@/renderer/platform/atoms/rpc-lifecycle'
import {
  hydrateScanProvidersAtom,
  refreshScanAtom,
  rehydrateScanAtom,
  type ScanHydrationState,
  scanStateAtom,
} from '@/renderer/platform/atoms/scan-atoms'
import {
  loadCadenceAtom,
  loadCurrencyOptionsAtom,
  setCadenceAtom,
  setCurrencyAtom,
} from '@/renderer/platform/atoms/settings-atoms'
import { pinWindowAtom } from '@/renderer/platform/hooks/use-remote-query.js'
import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc'
import { registry, runtime } from '@/renderer/platform/renderer-runtime'
import { navigationAtom } from '@/renderer/platform/subscribe'

export function shouldStartInitialScan(hydration: ScanHydrationState, scanning: boolean): boolean {
  return hydration === 'unscanned' && !scanning
}

export const bootstrapInitialScan: <R>(
  waitForNativeEvents: Effect.Effect<unknown, never, R>,
  hydrateScan: Effect.Effect<ScanHydrationState, unknown, R>,
  isScanning: () => boolean,
  startScan: () => Effect.Effect<unknown, unknown, R>,
) => Effect.Effect<void, unknown, R> = Effect.fn('UseAppBootstrap.bootstrapInitialScan')(function* <R>(
  waitForNativeEvents: Effect.Effect<unknown, never, R>,
  hydrateScan: Effect.Effect<ScanHydrationState, unknown, R>,
  isScanning: () => boolean,
  startScan: () => Effect.Effect<unknown, unknown, R>,
) {
  yield* waitForNativeEvents
  const hydration = yield* hydrateScan
  if (shouldStartInitialScan(hydration, isScanning())) yield* startScan()
})

/** Again on every connection: a server that stopped during its first scan does not start another one by itself. */
export const onEachConnection = <R>(
  readiness: Stream.Stream<AppLifecycleReadiness>,
  bootstrap: Effect.Effect<unknown, unknown, R>,
): Effect.Effect<void, never, R> =>
  readiness.pipe(
    Stream.map(({ state }) => state),
    Stream.changes,
    Stream.filter(state => state === 'ready'),
    Stream.runForEach(() => Effect.ignore(bootstrap)),
  )

export const appBootstrapAtom = runtime(get =>
  Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer),
).atom(get => {
  get.mount(hydrateScanProvidersAtom)
  get.mount(setCadenceAtom)
  get.mount(setCurrencyAtom)
  get.addFinalizer(mountSettingsCapabilityWorkflow(get.registry))
  const preferences = get.registry.get(preferencesAtom)
  let thresholdKey = `${preferences.skillsFrequency}\0${preferences.skillsSpread}`
  get.subscribe(preferencesAtom, next => {
    const nextKey = `${next.skillsFrequency}\0${next.skillsSpread}`
    if (nextKey === thresholdKey) return
    thresholdKey = nextKey
    const request = get.registry.get(coachSkillDetectionSlot.requestAtom)
    if (request)
      get.registry.set(coachSkillDetectionSlot.requestAtom, {
        ...request,
        frequency: next.skillsFrequency,
        spread: next.skillsSpread,
      })
  })
  const bootstrap = Effect.gen(function* () {
    yield* bootstrapInitialScan(
      Effect.void,
      Effect.suspend(() => get.setResult(rehydrateScanAtom, undefined)),
      () => get.registry.get(scanStateAtom).scanning,
      () => get.setResult(refreshScanAtom, undefined),
    )
    yield* Effect.all([get.setResult(loadCadenceAtom, undefined), get.setResult(loadCurrencyOptionsAtom, undefined)], {
      concurrency: 'unbounded',
    })
  })
  // Readiness comes from native application events, independently of navigation.
  return onEachConnection(get.stream(appLifecycleReadinessAtom), bootstrap)
})

/** The window root owns bootstrap and event subscriptions across React remounts. */
export function useAppBootstrap(): void {
  useEffect(() => {
    // Never unregistered: the pinned lifecycle atom outlives React remounts.
    registerAppLifecycleHandlers()
    pinWindowAtom(registry, navigationAtom)
    pinWindowAtom(registry, appRpcLifecycleAtom)
    pinWindowAtom(registry, appBootstrapAtom)
  }, [])
}
