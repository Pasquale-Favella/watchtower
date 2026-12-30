import type { ChatLinkTarget } from '@watchtower/shared/chat-links'
import type { ConversationId, TaskId } from '@watchtower/shared/schemas/workspace'

import { navigateToSection } from '@/renderer/platform/navigation'

import { useWorkspaceChatReferenceTask } from '../hooks.js'
import { useWorkspaceNavigation } from '../navigation/use-workspace-navigation.js'

export type ChatReferenceState =
  | { readonly status: 'loading' }
  | { readonly status: 'unavailable' }
  | { readonly status: 'ready'; readonly title: string; readonly open: () => void }

/** Read live, so a renamed chat shows its current title. A deleted chat or Conversation reads as unavailable. */
export function useChatReference(target: ChatLinkTarget): ChatReferenceState {
  const remote = useWorkspaceChatReferenceTask(target.taskId as TaskId)
  const { openChat } = useWorkspaceNavigation()
  // A failed refresh reads as unavailable rather than a stale link.
  if (remote._tag === 'Failed' || (remote._tag === 'Ready' && remote.staleError)) return { status: 'unavailable' }
  if (remote._tag === 'Loading') return { status: 'loading' }
  const detail = remote.data
  const conversation = target.conversationId
    ? detail.conversations.find(item => item.id === target.conversationId)
    : undefined
  // Conversations are paged; a link to one past the first page still opens, under the Task's title.
  if (target.conversationId && !conversation && !detail.nextAfterConversationId) return { status: 'unavailable' }
  return {
    status: 'ready',
    title: conversation?.title || detail.task.title,
    open: () => {
      openChat({
        projectId: detail.task.projectId,
        taskId: detail.task.id,
        conversationId: (target.conversationId as ConversationId | undefined) ?? null,
      })
      navigateToSection('workspace')
    },
  }
}
