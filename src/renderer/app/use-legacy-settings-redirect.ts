import { useEffect } from 'react'

import { useAppVerticalStore } from '@/renderer/platform/hooks/use-app-vertical-store'
import { useSettingsDialogStore } from '@/renderer/platform/hooks/use-settings-dialog-store'
import { navigateToVertical } from '@/renderer/platform/navigation'

/** Opens the settings dialog and returns to the previous vertical, for links that still point at /settings. */
export function useLegacySettingsRedirect(): void {
  const { showSettings } = useSettingsDialogStore()
  const { vertical, lastAnalyticsDestination } = useAppVerticalStore()

  useEffect(() => {
    showSettings()
    navigateToVertical(vertical, lastAnalyticsDestination)
  }, [lastAnalyticsDestination, showSettings, vertical])
}
