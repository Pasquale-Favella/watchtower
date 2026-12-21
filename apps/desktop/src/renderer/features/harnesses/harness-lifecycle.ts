import type { AppLifecycleHandler } from '@/renderer/platform/atoms/rpc-lifecycle'

import { harnessMaintenanceChangedAtom } from './harness-maintenance-atoms'
import { harnessRowsAtom } from './harness-rows-atoms'
import { harnessSettingsChangedAtom } from './harness-settings-atoms'

/** Harness rows, settings and maintenance rows follow the app lifecycle stream. */
export const harnessLifecycleHandler: AppLifecycleHandler = {
  onEvent: (registry, event) => {
    if (event._tag === 'HarnessesChanged') registry.set(harnessRowsAtom, event.rows)
    else if (event._tag === 'HarnessSettingsChanged') registry.set(harnessSettingsChangedAtom, event.settings)
    else if (event._tag === 'HarnessMaintenanceChanged') registry.set(harnessMaintenanceChangedAtom, event.rows)
  },
  onSnapshot: (registry, state) => {
    if (state.harnesses !== undefined) registry.set(harnessRowsAtom, state.harnesses)
  },
}
