import type { ConversationId, ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'

import { DamagedDatabasePanel } from '@/renderer/components/blocks/DamagedDatabasePanel'

import { WorkspaceChatColumn } from './conversation/WorkspaceChatColumn.js'
import { useWorkspaceDamage } from './hooks.js'
import { useWorkspaceHotkeys } from './navigation/use-workspace-hotkeys.js'
import { useSelectedWorkspaceProject, useWorkspaceNavigation } from './navigation/use-workspace-navigation.js'
import { WorkspaceNewChat } from './new-chat/WorkspaceNewChat.js'
import { WorkspacePaletteCommands } from './palette/WorkspacePaletteCommands.js'
import { WorkspaceProjectDialog } from './projects/WorkspaceProjectDialog.js'

export function WorkspaceView() {
  const { navigation, selectProject, selectTask, selectConversation } = useWorkspaceNavigation()
  useWorkspaceHotkeys()
  const damaged = useWorkspaceDamage()

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" aria-label="Agent workspace">
      <WorkspaceProjectDialog />
      <WorkspacePaletteCommands />
      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" aria-label="Selected task">
        {damaged ? (
          <DamagedDatabasePanel damaged={damaged} className="m-4" />
        ) : navigation.taskId ? (
          <WorkspaceChatColumn
            key={navigation.taskId}
            taskId={navigation.taskId}
            selectedConversationId={navigation.conversationId}
            onSelectTask={selectTask}
            onSelectConversation={selectConversation}
          />
        ) : (
          <SelectedProjectNewChat
            projectId={navigation.projectId}
            onProjectChange={selectProject}
            onStarted={(projectId, taskId, conversationId) => {
              selectProject(projectId)
              selectTask(taskId)
              selectConversation(conversationId)
            }}
          />
        )}
      </section>
    </main>
  )
}

/** Uses the remembered Project only while it still loads. */
function SelectedProjectNewChat({
  projectId,
  onProjectChange,
  onStarted,
}: {
  readonly projectId: ProjectId | null
  readonly onProjectChange: (projectId: ProjectId | null) => void
  readonly onStarted: (projectId: ProjectId, taskId: TaskId, conversationId: ConversationId) => void
}) {
  const selected = useSelectedWorkspaceProject(projectId)
  return <WorkspaceNewChat projectId={selected.projectId} onProjectChange={onProjectChange} onStarted={onStarted} />
}
