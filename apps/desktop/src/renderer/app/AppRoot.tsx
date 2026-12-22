import { Outlet } from '@tanstack/react-router'

import { useAppBootstrap } from '@/renderer/app/use-app-bootstrap'
import { SidebarInset, SidebarProvider } from '@/renderer/components/ui/sidebar'
import { TooltipProvider } from '@/renderer/components/ui/tooltip'
import { SettingsDialog } from '@/renderer/features/settings/SettingsView'
import { useSettingsHotkey } from '@/renderer/features/settings/use-settings-hotkey'
import { AppSidebar } from '@/renderer/features/shell/app-sidebar'
import { Onboarding } from '@/renderer/features/shell/Onboarding'
import { SidebarToggleShortcut } from '@/renderer/features/shell/SidebarToggleShortcut'
import { Splash } from '@/renderer/features/shell/splash/Splash'
import { useShellStore } from '@/renderer/features/shell/use-shell-store'
import { useSidebarWidth } from '@/renderer/features/shell/use-sidebar-width'
import { useSyncAppVerticalFromRoute } from '@/renderer/platform/hooks/use-app-vertical-store'

export function AppRoot() {
  useAppBootstrap()
  useSyncAppVerticalFromRoute()
  useSettingsHotkey()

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
          <AppSidebar />
          <SidebarInset className="min-h-0 min-w-0">
            <ApplicationConnectionNotice />
            <Outlet />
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
