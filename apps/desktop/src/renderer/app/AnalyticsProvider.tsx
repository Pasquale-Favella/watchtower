import { Outlet } from '@tanstack/react-router'

import { AnalyticsPaletteCommands } from '@/renderer/features/shell/AnalyticsPaletteCommands'
import { ScanIndicator } from '@/renderer/features/shell/ScanIndicator'
import { useAppHotkeys } from '@/renderer/platform/hooks/use-app-hotkeys'

/** Workspace sits outside this route, so these shortcuts do not apply there. */
export function AnalyticsProvider() {
  useAppHotkeys()

  return (
    <>
      <AnalyticsPaletteCommands />
      <ScanIndicator />
      <Outlet />
    </>
  )
}
