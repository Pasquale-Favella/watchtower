import { Rpc, RpcGroup } from 'effect/rpc'

import { orbChatsSchema, orbSummarySchema } from '../schemas/orb-chats.js'
import { WorkspaceRpcError } from './workspace.js'

/** Both send the current state first, then every change. */
export const OrbChatsRpcGroup = RpcGroup.make(
  Rpc.make('orb-chats:summary', { success: orbSummarySchema, error: WorkspaceRpcError, stream: true }),
  Rpc.make('orb-chats:list', { success: orbChatsSchema, error: WorkspaceRpcError, stream: true }),
)
