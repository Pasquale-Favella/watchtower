import { useEffect } from 'react'

import type { ConversationId } from '@/shared/schemas/workspace.js'
import type { WorkspaceConversationPageItem } from '@/shared/schemas/workspace-store.js'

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
