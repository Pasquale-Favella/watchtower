import type { AppLifecycleHandler } from '@/renderer/platform/atoms/rpc-lifecycle'

import { harnessAuthChangedAtom } from './harness-auth-atoms'

export const settingsLifecycleHandler: AppLifecycleHandler = {
  onEvent: (registry, event) => {
    if (event._tag === 'HarnessAuthChanged') registry.set(harnessAuthChangedAtom, event.state)
  },
}
