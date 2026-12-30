import { readOrbChats } from '@watchtower/core/application/queries/orb-chats-query'
import { rpcBoundary } from '@watchtower/infrastructure/rpc/rpc-boundary'
import { OrbChatsRpcGroup } from '@watchtower/shared/rpc/orb-chats'
import { WorkspaceRpcError } from '@watchtower/shared/rpc/workspace'
import { EMPTY_ORB_CHATS } from '@watchtower/shared/schemas/orb-chats'
import * as Effect from 'effect/Effect'
import * as Equal from 'effect/Equal'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'

import { WorkspaceHost } from '../workspace/host.js'

const unavailable = () => WorkspaceRpcError.of('unavailable')
const safe = rpcBoundary({
  op: 'rpc.orb-chats',
  expected: (): WorkspaceRpcError | undefined => undefined,
  unexpected: unavailable,
  interrupted: unavailable,
}).effect

/** A burst of writes, such as a turn that ends and starts the next one, is read once at its end. */
const SETTLED_AFTER = '150 millis'

export const orbChatsHandlers = Layer.unwrap(
  Effect.gen(function* () {
    const host = yield* WorkspaceHost
    // The orb never opens Workspace: while nothing else has, no chat is running.
    const read = Effect.gen(function* () {
      const { state } = yield* SubscriptionRef.get(host.status)
      if (state === 'not-started' || state === 'stopped') return [EMPTY_ORB_CHATS]
      return state === 'ready' ? [yield* safe(readOrbChats(host.store))] : []
    })
    const chats = yield* Stream.merge(
      SubscriptionRef.changes(host.status),
      SubscriptionRef.changes(host.chatActivity),
    ).pipe(
      // Not a debounce: agents that never stop writing would hold it back for good.
      Stream.buffer({ capacity: 1, strategy: 'sliding' }),
      Stream.mapEffect(() => Effect.delay(read, SETTLED_AFTER)),
      Stream.flatMap(Stream.fromIterable),
      Stream.changesWith((before, after) => Equal.equals(before, after)),
      // The orb and its panel show one read.
      Stream.share({ capacity: 'unbounded', replay: 1 }),
    )
    return OrbChatsRpcGroup.toLayer({
      'orb-chats:list': () => chats,
      'orb-chats:summary': () =>
        chats.pipe(
          Stream.map(({ summary }) => summary),
          Stream.changesWith((before, after) => Equal.equals(before, after)),
        ),
    })
  }),
)
