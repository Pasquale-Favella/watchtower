import { Outlet } from '@tanstack/react-router'

import { useAppBootstrap } from '@/renderer/app/use-app-bootstrap'
import { SidebarInset, SidebarProvider } from '@/renderer/components/ui/sidebar'
import { TooltipProvider } from '@/renderer/components/ui/tooltip'
import { SettingsDialog } from '@/renderer/features/settings/SettingsView'
import { useSettingsHotkey } from '@/renderer/features/settings/use-settings-hotkey'
import { AppSidebar } from '@/renderer/features/shell/app-sidebar'
import { AppPaletteCommands } from '@/renderer/features/shell/AppPaletteCommands'
import { CommandPalette } from '@/renderer/features/shell/CommandPalette'
import { Onboarding } from '@/renderer/features/shell/Onboarding'
import { SidebarToggleShortcut } from '@/renderer/features/shell/SidebarToggleShortcut'
import { Splash } from '@/renderer/features/shell/splash/Splash'
import { usePaletteHotkey } from '@/renderer/features/shell/use-palette-hotkey'
import { useShellStore } from '@/renderer/features/shell/use-shell-store'
import { useSidebarWidth } from '@/renderer/features/shell/use-sidebar-width'
import { useSyncAppVerticalFromRoute } from '@/renderer/platform/hooks/use-app-vertical-store'

export function AppRoot() {
  useAppBootstrap()
  useSyncAppVerticalFromRoute()
  useSettingsHotkey()
  usePaletteHotkey()

  const { hydrated, onboardingVertical } = useShellStore()
  const sidebarWidth = useSidebarWidth()

  if (!hydrated) {
    return (
      <>
        <div className="fixed inset-x-0 top-0 z-50">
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
        <SidebarProvider className="h-screen" resize={sidebarWidth}>
          <SidebarToggleShortcut />
          <AppPaletteCommands />
          <CommandPalette />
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
  if (!message) return null
  return (
    <p role="status" className="bg-background text-destructive border-b px-4 py-2 text-xs">
      {message}
    </p>
  )
}
