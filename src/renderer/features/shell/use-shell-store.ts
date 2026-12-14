import { useAtomValue } from '@effect/atom-react'

import { useSettingsPreferencesStore } from '@/renderer/features/settings/public.js'
import { appLifecycleReadinessAtom } from '@/renderer/platform/atoms/rpc-lifecycle.js'
import { useLedgerOutageHoldsShell } from '@/renderer/platform/hooks/use-ledger-status.js'
import { useScanHydrated } from '@/renderer/platform/hooks/use-scan-store.js'

export function useShellStore() {
  // A damaged or rebuilding ledger cannot hydrate: the shell opens anyway, Workspace works, the ledger screens show the
  // ledger's state, and the rescan after a rebuild runs without the splash.
  const scanHydrated = useScanHydrated()
  const ledgerOutage = useLedgerOutageHoldsShell()
  const hydrated = scanHydrated || ledgerOutage
  const { preferences } = useSettingsPreferencesStore()
  const connectionMessage = useAtomValue(appLifecycleReadinessAtom).message

  return { hydrated, onboarded: preferences.onboarded, connectionMessage }
}
