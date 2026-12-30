import { SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/renderer/components/ui/sidebar'
import { remoteData } from '@/renderer/platform/lib/remote'

import { useDirectorOverview, useOpenDirector } from './director-hooks.js'
import { DirectorMascot } from './DirectorMascot.js'

export function DirectorSidebarItem({ active }: { readonly active: boolean }) {
  const waiting = remoteData(useDirectorOverview())?.waiting.length ?? 0
  const openDirector = useOpenDirector()
  const { setOpenMobile } = useSidebar()
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={active}
        tooltip="Director"
        onClick={() => {
          openDirector(waiting)
          setOpenMobile(false)
        }}
      >
        <DirectorMascot mood={waiting > 0 ? 'approval' : 'idle'} />
        <span>Director</span>
      </SidebarMenuButton>
      {waiting > 0 && (
        <SidebarMenuBadge className="bg-primary/15 text-primary rounded-full px-1.5">
          {waiting} to review
        </SidebarMenuBadge>
      )}
    </SidebarMenuItem>
  )
}
