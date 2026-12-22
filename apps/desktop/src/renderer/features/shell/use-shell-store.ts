import { useAtomValue } from '@effect/atom-react'

import { useSettingsPreferencesStore } from '@/renderer/features/settings/public.js'
import { ONBOARDED_PREFERENCE } from '@/renderer/features/shell/onboarding-steps.js'
import { appVerticalAtom } from '@/renderer/platform/atoms/app-vertical-atoms.js'
import { appLifecycleReadinessAtom } from '@/renderer/platform/atoms/rpc-lifecycle.js'
import { useLedgerOutageHoldsShell } from '@/renderer/platform/hooks/use-ledger-status.js'
import { useScanHydrated } from '@/renderer/platform/hooks/use-scan-store.js'

export function useShellStore() {
  // A damaged or rebuilding ledger cannot hydrate, so the shell opens anyway and the ledger screens show its state.
  const scanHydrated = useScanHydrated()
  const ledgerOutage = useLedgerOutageHoldsShell()
  const hydrated = scanHydrated || ledgerOutage
  const { preferences } = useSettingsPreferencesStore()
  const connectionMessage = useAtomValue(appLifecycleReadinessAtom).message
  const vertical = useAtomValue(appVerticalAtom)
  const onboardingVertical = preferences[ONBOARDED_PREFERENCE[vertical]] ? undefined : vertical

  return { hydrated, onboardingVertical, connectionMessage }
}
