import type { AppLifecycleHandler } from '@/renderer/platform/atoms/rpc-lifecycle'

import { harnessAuthChangedAtom } from './harness-auth-atoms'
import { harnessInstallChangedAtom } from './harness-install-atoms'

/** Settings > Providers install and sign-in flows follow the app lifecycle stream. */
export const settingsLifecycleHandler: AppLifecycleHandler = {
  onEvent: (registry, event) => {
    if (event._tag === 'HarnessInstallChanged') registry.set(harnessInstallChangedAtom, event.state)
    else if (event._tag === 'HarnessAuthChanged') registry.set(harnessAuthChangedAtom, event.state)
  },
}
