import { Outlet } from '@tanstack/react-router'

import { CommandPalette } from '@/renderer/features/shell/CommandPalette'
import { ScanIndicator } from '@/renderer/features/shell/ScanIndicator'
import { useAppHotkeys } from '@/renderer/platform/hooks/use-app-hotkeys'

/** Analytics-only window shortcuts and scan status. Workspace sits outside this route. */
export function AnalyticsProvider() {
  useAppHotkeys()

  return (
    <>
      <CommandPalette />
      <ScanIndicator />
      <Outlet />
    </>
  )
}
