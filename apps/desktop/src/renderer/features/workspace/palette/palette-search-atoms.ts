import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query.js'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'

import { workspaceQueryKey, type WorkspaceRequest } from '../lib.js'

const chatSearchSlot = () =>
  createRpcQuerySlot({
    key: workspaceQueryKey,
    query: (request: WorkspaceRequest<'workspace:searchChats'>, id: string) =>
      ApplicationClient.query('workspace:searchChats', request, { serializationKey: id }),
  })

export const paletteRecentChatsSlot = chatSearchSlot()
export const paletteChatSearchSlot = chatSearchSlot()

/** Its own slot: the sidebar pages through the shared one. */
export const paletteProjectsSlot = createRpcQuerySlot({
  key: workspaceQueryKey,
  query: (request: WorkspaceRequest<'workspace:listProjects'>, id: string) =>
    ApplicationClient.query('workspace:listProjects', request, { serializationKey: id }),
})
