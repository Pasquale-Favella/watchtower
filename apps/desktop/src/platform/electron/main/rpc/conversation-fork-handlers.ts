import { WorkspaceConversationForks } from '@watchtower/core/application/commands/conversation-forks'
import { ConversationForkRpcGroup } from '@watchtower/shared/rpc/conversation-forks'
import { ConversationForkError } from '@watchtower/shared/schemas/conversation-forks'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'
import { WorkspaceHost } from '@/platform/electron/main/workspace/host.js'

const isConversationForkError = Schema.is(ConversationForkError)

const unavailable = () => new ConversationForkError({ code: 'unavailable', message: 'Chat forks are unavailable.' })

const safe = rpcBoundary({
  op: 'rpc.conversation-forks',
  expected: (error: unknown) => (isConversationForkError(error) ? error : undefined),
  unexpected: unavailable,
  interrupted: unavailable,
}).effect

export const conversationForkHandlers = Layer.unwrap(
  Effect.gen(function* () {
    const service = yield* WorkspaceConversationForks
    const host = yield* WorkspaceHost
    const ready = <A, E, R>(effect: Effect.Effect<A, E, R>) => safe(Effect.andThen(host.ensureOpen, effect))
    return ConversationForkRpcGroup.toLayer({
      'conversationFork:create': request => ready(service.create(request)),
      'conversationFork:links': ({ conversationId }) => ready(service.links(conversationId)),
    })
  }),
)
