import type { ConversationId, TaskId } from '@watchtower/shared/schemas/workspace'
import { MessagesSquare } from 'lucide-react'

import { useErrorToast } from '@/renderer/platform/lib/error-toast.js'

import { type RightPanelSurface, surfaceResource } from '../right-panel/right-panel-state.js'
import type { RightPanelSurfaceDefinition } from '../right-panel/surface-registry.js'
import type { RightPanelControls } from '../right-panel/use-right-panel.js'
import { useCreateSideChat, useDeleteSideChat, useSideChatTabs } from './hooks.js'
import { SideChatPane } from './SideChatPane.js'
import { SideChatTabLabel } from './SideChatTabLabel.js'
import { sideChatTabName } from './status.js'

/** Side chats about the parent conversation. Available once the parent has a Task. */
export function useSideChatSurface({
  parent,
  parentTitle,
  parentBusy,
  diffAvailable,
  panel,
  onRunShellCommand,
}: {
  readonly parent?: { readonly taskId: TaskId; readonly conversationId: ConversationId } | undefined
  readonly parentTitle?: string | undefined
  readonly parentBusy?: boolean | undefined
  readonly diffAvailable?: boolean | undefined
  readonly panel: RightPanelControls
  readonly onRunShellCommand?: ((command: string) => void) | undefined
}): RightPanelSurfaceDefinition {
  const sideChat = useCreateSideChat()
  const deleteSideChat = useDeleteSideChat()
  const tabs = useSideChatTabs()
  useErrorToast('workspace:panel:side-chat', "Couldn't open side chat", sideChat.error)
  // Closing a side chat that never ran deletes it; one that ran is kept and can be reopened from details.
  const release = async (surface: RightPanelSurface): Promise<void> => {
    await deleteSideChat.remove({
      id: surfaceResource(surface),
      parentTaskId: parent?.taskId ?? null,
      onlyIfUnused: true,
    })
  }
  function open(): void {
    if (!parent) return
    void sideChat
      .create({ parentTaskId: parent.taskId, parentConversationId: parent.conversationId })
      .then(binding => {
        if (binding) panel.addSurface('side-chat', binding.id)
      })
      .catch(() => undefined)
  }
  return {
    kinds: ['side-chat'],
    icon: MessagesSquare,
    launcher: {
      label: 'Side chat',
      hint: parent ? 'Ask about this conversation in a side chat' : 'Available after the first message',
      onAdd: parent ? open : undefined,
    },
    tabLabel: (surface, title) => <SideChatTabLabel id={surfaceResource(surface)} fallback={title} />,
    tabAccessibleName: (surface, title) => {
      const tab = tabs[surfaceResource(surface)]
      return sideChatTabName(tab?.title ?? title, tab?.state ?? null)
    },
    release,
    render: (surface, visible) => (
      <SideChatPane
        id={surfaceResource(surface)}
        visible={visible}
        parentTitle={parentTitle ?? ''}
        parentBusy={parentBusy ?? false}
        onOpenDiff={diffAvailable === false ? undefined : () => panel.openSurface('diff')}
        onRunShellCommand={onRunShellCommand}
        onClose={() => void release(surface).then(() => panel.closeSurface(surface))}
        onDeleted={() => panel.closeSurface(surface)}
        onOpenFile={panel.openFile}
      />
    ),
  }
}
