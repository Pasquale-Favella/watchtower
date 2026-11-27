import { useEffect } from 'react'

import { navigateToVertical } from '@/renderer/app/navigation'
import { useSettingsDialogStore } from '@/renderer/features/settings/use-settings-dialog-store'
import { useAppVerticalStore } from '@/renderer/stores/hooks/use-app-vertical-store'

/** Opens the settings dialog and returns to the previous vertical, for links that still point at /settings. */
export function useLegacySettingsRedirect(): void {
  const { showSettings } = useSettingsDialogStore()
  const { vertical, lastAnalyticsDestination } = useAppVerticalStore()

  useEffect(() => {
    showSettings()
    navigateToVertical(vertical, lastAnalyticsDestination)
  }, [lastAnalyticsDestination, showSettings, vertical])
}
