import type { AppLifecycleHandler } from '@/renderer/platform/atoms/rpc-lifecycle'

import { invalidateWorkspaceConnections } from './connection-atoms'

/** Main invalidated its connection catalog. */
export const workspaceConnectionsLifecycleHandler: AppLifecycleHandler = {
  onEvent: (registry, event) => {
    if (event._tag === 'HarnessesChanged') invalidateWorkspaceConnections(registry)
  },
}
