import { type RpcMessagePort, RpcPortError } from '@watchtower/shared/rpc/port-protocol'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import type * as Scope from 'effect/Scope'
import * as Socket from 'effect/socket/Socket'

/**
 * Lives as long as the scope. Reads on only when the protocol has subscribed and taken the last frames,
 * so nothing is lost early and a burst makes the socket pause the peer.
 */
export const socketMessagePort = Effect.fnUntraced(function* (
  socket: Socket.Socket,
): Effect.fn.Return<RpcMessagePort, Socket.SocketError, Scope.Scope> {
  const reader = yield* socket.reader
  const writer = yield* socket.writer
  const decoder = new TextDecoder()
  let closed = false
  const subscribed = yield* Deferred.make<undefined>()
  const receivers = new Set<(frame: unknown) => Effect.Effect<void>>()
  const closeListeners = new Set<() => void>()

  const markClosed = (): void => {
    if (closed) return
    closed = true
    receivers.clear()
    for (const listener of [...closeListeners]) {
      try {
        listener()
      } catch {
        // A consumer callback must not prevent other close handlers from running.
      }
    }
    closeListeners.clear()
  }
  const deliver = (frame: string): Effect.Effect<void> =>
    Effect.forEach([...receivers], offer => offer(frame), { discard: true })

  yield* Effect.addFinalizer(() => Effect.sync(markClosed))
  yield* Effect.forkScoped(
    Effect.gen(function* () {
      while (true) {
        const batch = yield* reader.pull
        yield* Deferred.await(subscribed)
        for (const chunk of batch) yield* deliver(typeof chunk === 'string' ? chunk : decoder.decode(chunk))
      }
    }).pipe(Effect.ensuring(Effect.sync(markClosed))),
  )

  return {
    send: frame =>
      closed
        ? Effect.fail(new RpcPortError({ code: 'closed' }))
        : writer.write(frame).pipe(Effect.mapError(() => new RpcPortError({ code: 'send-failed' }))),
    subscribe: (_receive, offer) =>
      Effect.sync(() => {
        if (closed) return () => undefined
        receivers.add(offer)
        Deferred.doneUnsafe(subscribed, Exit.succeed(undefined))
        return () => {
          receivers.delete(offer)
        }
      }),
    subscribeClose: onClose =>
      Effect.sync(() => {
        if (closed) {
          onClose()
          return () => undefined
        }
        closeListeners.add(onClose)
        return () => {
          closeListeners.delete(onClose)
        }
      }),
    close: () =>
      closed
        ? Effect.void
        : writer.write(new Socket.CloseEvent(1000)).pipe(Effect.ignore, Effect.andThen(Effect.sync(markClosed))),
  }
})
