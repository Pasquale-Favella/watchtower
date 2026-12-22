import type { ConversationForkLinks } from '@watchtower/shared/schemas/conversation-forks'
import type { ConversationId } from '@watchtower/shared/schemas/workspace'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'

import { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'

/** ADR 0056 */
export const conversationForkLinksAtom = Atom.family((conversationId: ConversationId) =>
  ApplicationClient.query(
    'conversationFork:links',
    { conversationId },
    { serializationKey: `fork-links:${conversationId}` },
  ),
)

/** For the Coach chat, which has no Conversation to read links for. */
export const noConversationForkLinksAtom = Atom.make(
  AsyncResult.success<ConversationForkLinks>({ origin: null, forks: [] }),
)
