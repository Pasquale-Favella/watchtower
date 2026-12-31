import { Outlet } from '@tanstack/react-router'

import { isOpenedOnChat } from '@/renderer/app/open-linked-chat'
import { useAppBootstrap } from '@/renderer/app/use-app-bootstrap'
import { Button } from '@/renderer/components/ui/button'
import { SidebarInset, SidebarProvider } from '@/renderer/components/ui/sidebar'
import { TooltipProvider } from '@/renderer/components/ui/tooltip'
import { machineStatusLabel, useMachines } from '@/renderer/features/machines/public'
import { SettingsDialog } from '@/renderer/features/settings/SettingsView'
import { useSettingsHotkey } from '@/renderer/features/settings/use-settings-hotkey'
import { AppSidebar } from '@/renderer/features/shell/app-sidebar'
import { Onboarding } from '@/renderer/features/shell/Onboarding'
import { SidebarToggleShortcut } from '@/renderer/features/shell/SidebarToggleShortcut'
import { Splash } from '@/renderer/features/shell/splash/Splash'
import { useShellStore } from '@/renderer/features/shell/use-shell-store'
import { useSidebarWidth } from '@/renderer/features/shell/use-sidebar-width'
import { useSyncAppVerticalFromRoute } from '@/renderer/platform/hooks/use-app-vertical-store'
import { isBrowser } from '@/renderer/platform/lib/browser-api'

export function AppRoot() {
  useAppBootstrap()
  useSyncAppVerticalFromRoute()
  useSettingsHotkey()

  const { hydrated, onboardingVertical } = useShellStore()
  const sidebarWidth = useSidebarWidth()

  if (!hydrated) {
    return (
      <>
        {/* Above the splash, and below the row that drags the window. */}
        <div className="fixed inset-x-0 top-(--titlebar-height) z-101">
          <ApplicationConnectionNotice />
        </div>
        <Splash />
      </>
    )
  }

  return (
    <>
      <TooltipProvider delay={0}>
        <SettingsDialog />
        <SidebarProvider
          className="h-full min-h-0"
          resize={sidebarWidth}
          defaultOpenMobile={isBrowser() && !isOpenedOnChat && !onboardingVertical}
        >
          <SidebarToggleShortcut />
          <AppSidebar />
          <SidebarInset className="min-h-0 min-w-0 md:peer-data-[state=collapsed]:[--titlebar-row-start:var(--sidebar-width-icon)] md:peer-data-[state=expanded]:[--titlebar-row-start:var(--sidebar-width)]">
            <Outlet />
            {/* The later drag region wins, so the header's would cover the half of the resize rail that reaches over it. */}
            <div
              aria-hidden
              className="pointer-events-none absolute top-0 left-0 hidden h-(--titlebar-height) w-2 [-webkit-app-region:no-drag] md:block"
            />
            <div className="absolute inset-x-0 top-(--titlebar-height) z-10">
              <ApplicationConnectionNotice />
            </div>
          </SidebarInset>
        </SidebarProvider>
      </TooltipProvider>
      {onboardingVertical && <Onboarding key={onboardingVertical} vertical={onboardingVertical} />}
    </>
  )
}

function ApplicationConnectionNotice() {
  const { connectionMessage: message } = useShellStore()
  const { machines, current, retry, moveTo } = useMachines()
  const machine = machines?.find(item => item.host === current)
  // Without this, a window whose machine is off could not be brought back.
  if (current !== null && (message || machine?.state._tag === 'Unavailable'))
    return (
      <div role="status" className="bg-background flex items-center gap-2 border-b px-4 py-2 text-xs">
        <p className="text-destructive min-w-0 truncate">
          {current}: {machine?.state._tag === 'Unavailable' ? machineStatusLabel(machine) : 'reconnecting…'}
        </p>
        <Button type="button" variant="outline" size="xs" onClick={() => void retry(current)}>
          Retry
        </Button>
        <Button type="button" variant="outline" size="xs" onClick={() => void moveTo(null)}>
          Back to this computer
        </Button>
      </div>
    )
  if (!message) return null
  return (
    <p role="status" className="bg-background text-destructive border-b px-4 py-2 text-xs">
      {message}
    </p>
  )
}
