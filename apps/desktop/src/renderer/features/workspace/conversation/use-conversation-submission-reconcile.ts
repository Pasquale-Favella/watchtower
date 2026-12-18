import type { ConversationId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceConversationPageItem } from '@watchtower/shared/schemas/workspace-store'
import { useEffect } from 'react'

/** Settles the Conversation's pending start against the transcript each time loaded items change. */
export function useConversationSubmissionReconcile(
  reconcile: (conversationId: ConversationId, items: readonly WorkspaceConversationPageItem[]) => void,
  conversationId: ConversationId,
  items: readonly WorkspaceConversationPageItem[],
): void {
  useEffect(() => {
    reconcile(conversationId, items)
  }, [conversationId, items, reconcile])
}
