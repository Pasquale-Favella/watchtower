import type { ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import { FolderKanban } from 'lucide-react'

import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/renderer/components/ui/sidebar'

import { useWorkspaceNavigation } from '../navigation/use-workspace-navigation.js'
import { WorkspaceProjects } from '../projects/WorkspaceProjects.js'

/** Chat navigation across Projects for the workspace vertical's shared app sidebar. */
export function WorkspaceSidebar({ onNewChat }: { readonly onNewChat?: (projectId: ProjectId | null) => void }) {
  const { navigation, selectProject, selectTask } = useWorkspaceNavigation()
  const { setOpen, setOpenMobile } = useSidebar()
  const selectTaskFromSidebar = (taskId: TaskId | null) => {
    selectTask(taskId)
    setOpenMobile(false)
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
        </SidebarMenu>
        <div className="flex min-h-0 flex-1 flex-col group-data-[collapsible=icon]:hidden">
          <WorkspaceProjects
            selectedProjectId={navigation.projectId}
            selectedTaskId={navigation.taskId}
            onSelectProject={selectProject}
            onSelectTask={selectTaskFromSidebar}
            onNewChat={projectId => {
              selectProject(projectId)
              setOpenMobile(false)
              onNewChat?.(projectId)
            }}
          />
        </div>
      </SidebarGroupContent>
    </SidebarGroup>
  )
}
