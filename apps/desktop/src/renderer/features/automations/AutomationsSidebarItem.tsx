import { CalendarClock } from 'lucide-react'

import { SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/renderer/components/ui/sidebar'
import { useTick } from '@/renderer/platform/hooks/use-tick'
import { remoteData } from '@/renderer/platform/lib/remote'

import { soonestStart } from './automation-status.js'
import { useAutomations, useOpenAutomations } from './automations-hooks.js'

export function AutomationsSidebarItem({ active }: { readonly active: boolean }) {
  const now = useTick(30_000)
  const next = soonestStart(remoteData(useAutomations()) ?? [], now)
  const openAutomations = useOpenAutomations()
  const { setOpenMobile } = useSidebar()
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={active}
        tooltip="Automations"
        onClick={() => {
          openAutomations()
          setOpenMobile(false)
        }}
      >
        <CalendarClock />
        <span>Automations</span>
      </SidebarMenuButton>
      {next !== null && <SidebarMenuBadge className="text-muted-foreground font-normal">{next}</SidebarMenuBadge>}
    </SidebarMenuItem>
  )
}
