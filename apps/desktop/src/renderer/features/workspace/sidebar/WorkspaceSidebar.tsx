import type { ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import { FolderKanban } from 'lucide-react'
import type { ReactNode } from 'react'

import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/renderer/components/ui/sidebar'
import { navigateToSection } from '@/renderer/platform/navigation'

import { useWorkspaceNavigation } from '../navigation/use-workspace-navigation.js'
import { WorkspaceProjects } from '../projects/WorkspaceProjects.js'

export function WorkspaceSidebar({
  onNewChat,
  pages,
  pageOpen = false,
}: {
  readonly onNewChat?: (projectId: ProjectId | null) => void
  /** Menu items of the Workspace pages other than the chats. */
  readonly pages?: ReactNode
  /** One of those pages is open, so no chat is shown as selected. */
  readonly pageOpen?: boolean
}) {
  const { navigation, selectProject, selectTask } = useWorkspaceNavigation()
  const { setOpen, setOpenMobile } = useSidebar()
  const showChats = () => {
    navigateToSection('workspace')
    setOpenMobile(false)
  }
  const selectTaskFromSidebar = (taskId: TaskId | null) => {
    selectTask(taskId)
    showChats()
  }

  return (
    <SidebarGroup className="min-h-0 flex-1">
      <SidebarGroupContent className="flex min-h-0 flex-1 flex-col">
        <SidebarMenu className="hidden group-data-[collapsible=icon]:flex">
          <SidebarMenuItem>
            <SidebarMenuButton tooltip="Chats" aria-label="Open workspace navigation" onClick={() => setOpen(true)}>
              <FolderKanban />
              <span>Chats</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          {pages}
        </SidebarMenu>
        <div className="flex min-h-0 flex-1 flex-col group-data-[collapsible=icon]:hidden">
          <WorkspaceProjects
            selectedProjectId={navigation.projectId}
            pages={pages}
            selectedTaskId={pageOpen ? null : navigation.taskId}
            onSelectProject={selectProject}
            onSelectTask={selectTaskFromSidebar}
            onNewChat={projectId => {
              selectProject(projectId)
              showChats()
              onNewChat?.(projectId)
            }}
          />
        </div>
      </SidebarGroupContent>
    </SidebarGroup>
  )
}
