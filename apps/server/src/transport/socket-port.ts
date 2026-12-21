import { type RpcMessagePort, RpcPortError } from '@watchtower/shared/rpc/port-protocol'
import * as Effect from 'effect/Effect'
import type * as Scope from 'effect/Scope'
import * as Socket from 'effect/socket/Socket'

/**
 * Adapts one accepted WebSocket to the shared RPC port (ADR 0060). The port lives as long as the scope: closing it
 * closes the socket, and a socket the peer closes reports through `subscribeClose`. Frames that arrive before the
 * protocol subscribes are held, so a peer that speaks first loses nothing.
 */
export const socketMessagePort = Effect.fnUntraced(function* (
  socket: Socket.Socket,
): Effect.fn.Return<RpcMessagePort, Socket.SocketError, Scope.Scope> {
  const reader = yield* socket.reader
  const writer = yield* socket.writer
  const decoder = new TextDecoder()
  let closed = false
  let pending: Array<string> | undefined = []
  const receivers = new Set<(frame: unknown) => void>()
  const closeListeners = new Set<() => void>()

  const markClosed = (): void => {
    if (closed) return
    closed = true
    pending = undefined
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
  const deliver = (frame: string): void => {
    if (closed) return
    if (pending) pending.push(frame)
    else for (const receive of [...receivers]) receive(frame)
  }

  yield* Effect.addFinalizer(() => Effect.sync(markClosed))
  yield* Effect.forkScoped(
    Effect.gen(function* () {
      while (true) {
        const batch = yield* reader.pull
        for (const chunk of batch) deliver(typeof chunk === 'string' ? chunk : decoder.decode(chunk))
      }
    }).pipe(Effect.ensuring(Effect.sync(markClosed))),
  )

  return {
    send: frame =>
      closed
        ? Effect.fail(new RpcPortError({ code: 'closed' }))
        : writer.write(frame).pipe(Effect.mapError(() => new RpcPortError({ code: 'send-failed' }))),
    subscribe: receive =>
      Effect.sync(() => {
        if (closed) return () => undefined
        receivers.add(receive)
        const held = pending
        pending = undefined
        for (const frame of held ?? []) receive(frame)
        return () => {
          receivers.delete(receive)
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
