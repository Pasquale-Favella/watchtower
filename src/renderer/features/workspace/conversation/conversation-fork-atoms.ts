import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'

import { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'
import type { ConversationForkLinks } from '@/shared/schemas/conversation-forks.js'
import type { ConversationId } from '@/shared/schemas/workspace.js'

/** Where a Conversation was forked from, and the chats forked from it (ADR 0056). */
export const conversationForkLinksAtom = Atom.family((conversationId: ConversationId) =>
  ApplicationClient.query(
    'conversationFork:links',
    { conversationId },
    { serializationKey: `fork-links:${conversationId}` },
  ),
)

/** No Conversation to read links for, as in the Coach chat. */
export const noConversationForkLinksAtom = Atom.make(
  AsyncResult.success<ConversationForkLinks>({ origin: null, forks: [] }),
)
