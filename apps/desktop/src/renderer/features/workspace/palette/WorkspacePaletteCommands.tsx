import { NO_PROJECT_LABEL } from '@watchtower/shared/schemas/workspace-chat-search'
import { FolderPlus, MessageCircle, SquarePen } from 'lucide-react'

import { usePaletteCommands } from '@/renderer/platform/hooks/use-palette-commands'
import { PALETTE_ORDER, type PaletteCommand, type PaletteGroup } from '@/renderer/platform/lib/palette'
import { remoteData } from '@/renderer/platform/lib/remote'
import { displayShortcutForAction } from '@/renderer/platform/shortcuts'

import { useSelectedWorkspaceProject, useWorkspaceNavigation } from '../navigation/use-workspace-navigation.js'
import { ProjectAvatar } from '../projects/ProjectAvatar.js'
import { useWorkspaceProjectDialog } from '../projects/use-project-dialog.js'
import { usePaletteChats, usePaletteProjects } from './use-palette-search.js'

const RECENT_CHAT_COUNT = 6

/** Mounted while the Workspace is on screen. */
export function WorkspacePaletteCommands(): null {
  const { navigation, selectProject, openChat } = useWorkspaceNavigation()
  const projectDialog = useWorkspaceProjectDialog()
  const { chats, matched, searching, status } = usePaletteChats()
  const { projects, status: projectsStatus } = usePaletteProjects()

  // Opening the chat already on screen does nothing, so it is listed only when the user searches for it.
  const listedChats = searching
    ? chats
    : chats.filter(chat => chat.taskId !== navigation.taskId).slice(0, RECENT_CHAT_COUNT)
  const chatGroups: PaletteGroup[] = [
    {
      id: 'workspace:chats',
      heading: searching ? 'Chats' : 'Recent chats',
      kind: 'results',
      matched,
      status,
      commands: listedChats.map(chat => ({
        id: `workspace:chat:${chat.taskId}`,
        label: chat.title,
        detail: chat.projectName ?? NO_PROJECT_LABEL,
        icon: (
          <ProjectAvatar
            projectId={chat.projectName === null ? null : chat.projectId}
            name={chat.projectName ?? NO_PROJECT_LABEL}
          />
        ),
        current: chat.taskId === navigation.taskId,
        run: () => openChat({ projectId: chat.projectId, taskId: chat.taskId }),
      })),
    },
  ]
  usePaletteCommands('workspace:chats', PALETTE_ORDER.results, chatGroups)

  const selectedProject = remoteData(useSelectedWorkspaceProject(navigation.projectId).query)?.project
  const currentProject = selectedProject?.isScratch || selectedProject?.isCoach ? undefined : selectedProject
  const commands: PaletteCommand[] = [
    ...(currentProject
      ? [
          {
            id: 'workspace:new-chat',
            label: `New chat in ${currentProject.name}`,
            icon: <SquarePen />,
            run: () => selectProject(currentProject.id),
          },
        ]
      : []),
    {
      id: 'workspace:new-chat-in',
      label: 'New chat in project',
      icon: <SquarePen />,
      placeholder: 'Choose a project…',
      groups: [
        {
          id: 'workspace:new-chat-projects',
          heading: 'Projects',
          status: projectsStatus,
          commands: projects.map(project => ({
            id: `workspace:new-chat-in:${project.id}`,
            label: project.name,
            icon: <ProjectAvatar projectId={project.id} name={project.name} />,
            run: () => selectProject(project.id),
          })),
        },
      ],
    },
    {
      id: 'workspace:new-chat-without-project',
      label: 'New chat without a project',
      icon: <MessageCircle />,
      shortcut: displayShortcutForAction('newChatWithoutProject'),
      run: () => selectProject(null),
    },
    {
      id: 'workspace:add-project',
      label: 'Add project',
      icon: <FolderPlus />,
      keywords: ['open folder', 'clone repository'],
      shortcut: displayShortcutForAction('addProject'),
      run: projectDialog.open,
    },
  ]
  usePaletteCommands('workspace', PALETTE_ORDER.vertical, [{ id: 'workspace', heading: 'Workspace', commands }])
  return null
}
