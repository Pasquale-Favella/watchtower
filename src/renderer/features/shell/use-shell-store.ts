import { useAtomValue } from '@effect/atom-react'

import { useSettingsPreferencesStore } from '@/renderer/features/settings/public.js'
import { appLifecycleReadinessAtom } from '@/renderer/platform/atoms/rpc-lifecycle.js'
import { useScanHydrated } from '@/renderer/platform/hooks/use-scan-store.js'

export function useShellStore() {
  const hydrated = useScanHydrated()
  const { preferences } = useSettingsPreferencesStore()
  const connectionMessage = useAtomValue(appLifecycleReadinessAtom).message

  return { hydrated, onboarded: preferences.onboarded, connectionMessage }
}
