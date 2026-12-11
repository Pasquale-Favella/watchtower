import { harnessLifecycleHandler } from '@/renderer/features/harnesses/public'
import { settingsLifecycleHandler } from '@/renderer/features/settings/public'
import { updatesLifecycleHandler } from '@/renderer/features/updates/public'
// Imported from its module, not the workspace public barrel: the bootstrap path must not pull in the workspace UI and its workers.
import { workspaceConnectionsLifecycleHandler } from '@/renderer/features/workspace/connections/connection-lifecycle'
import { type AppLifecycleHandler, registerAppLifecycleHandler } from '@/renderer/platform/atoms/rpc-lifecycle'

import { resetLedgerQueries } from './reset-ledger'

/** Registration order is application order: harness rows land before workspace connections are re-listed. */
const APP_LIFECYCLE_HANDLERS: readonly AppLifecycleHandler[] = [
  harnessLifecycleHandler,
  settingsLifecycleHandler,
  updatesLifecycleHandler,
  workspaceConnectionsLifecycleHandler,
  { resetLedger: resetLedgerQueries },
]

/** The window composition root wires feature lifecycle handlers into the platform lifecycle stream. */
export function registerAppLifecycleHandlers(): () => void {
  const unregister = APP_LIFECYCLE_HANDLERS.map(registerAppLifecycleHandler)
  return () => {
    for (const release of unregister) release()
  }
}
