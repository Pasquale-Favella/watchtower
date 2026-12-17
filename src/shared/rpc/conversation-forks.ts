import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import {
  ConversationForkError,
  conversationForkLinksSchema,
  conversationForkSchema,
  forkConversationRequestSchema,
} from '@/shared/schemas/conversation-forks.js'
import { conversationIdSchema } from '@/shared/schemas/workspace.js'

export const ConversationForkRpcGroup = RpcGroup.make(
  Rpc.make('conversationFork:create', {
    payload: forkConversationRequestSchema,
    success: conversationForkSchema,
    error: ConversationForkError,
  }),
  Rpc.make('conversationFork:links', {
    payload: Schema.Struct({ conversationId: conversationIdSchema }),
    success: conversationForkLinksSchema,
    error: ConversationForkError,
  }),
)
