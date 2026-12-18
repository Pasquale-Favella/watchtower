import { WorkspaceSideChats } from '@watchtower/core/application/commands/workspace-side-chats'
import { WorkspaceSideChatRpcGroup } from '@watchtower/shared/rpc/workspace-side-chats'
import { SideChatError } from '@watchtower/shared/schemas/workspace-side-chats'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'
import { WorkspaceHost } from '@/platform/electron/main/workspace/host.js'

const isSideChatError = Schema.is(SideChatError)

const unavailable = () => new SideChatError({ code: 'unavailable', message: 'Side chats are unavailable.' })

const safe = rpcBoundary({
  op: 'rpc.side-chats',
  expected: (error: unknown) => (isSideChatError(error) ? error : undefined),
  unexpected: unavailable,
  interrupted: unavailable,
}).effect
export const workspaceSideChatHandlers = Layer.unwrap(
  Effect.gen(function* () {
    const service = yield* WorkspaceSideChats
    const host = yield* WorkspaceHost
    const ready = <A, E, R>(effect: Effect.Effect<A, E, R>) => safe(Effect.andThen(host.ensureOpen, effect))
    return WorkspaceSideChatRpcGroup.toLayer({
      'sideChat:create': request => ready(service.create(request)),
      'sideChat:get': ({ id }) => ready(service.get(id)),
      'sideChat:list': ({ parentTaskId }) =>
        ready(Effect.map(service.list(parentTaskId), items => ({ items: [...items] }))),
      'sideChat:bringBack': request => ready(service.bringBack(request)),
      'sideChat:delete': request => ready(service.delete(request)),
    })
  }),
)
