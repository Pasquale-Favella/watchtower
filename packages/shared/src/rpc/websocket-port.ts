import * as Effect from 'effect/Effect'

import { type RpcMessagePort, RpcPortError } from './port-protocol.js'

/** The WHATWG WebSocket surface both a sandboxed preload and Node's global WebSocket provide. */
export interface WebSocketLike {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void
  addEventListener(type: 'close' | 'error', listener: () => void): void
  removeEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void
  removeEventListener(type: 'close' | 'error', listener: () => void): void
}

const OPEN = 1

/** Adapts one open WebSocket to the shared RPC port (ADR 0060). Text frames only: binary frames close the port. */
export const rpcMessagePortFromWebSocket = (socket: WebSocketLike): RpcMessagePort => {
  let closed = false
  const closeListeners = new Set<() => void>()
  const onClose = (): void => {
    if (closed) return
    closed = true
    receivers.clear()
    pending = undefined
    socket.removeEventListener('message', onMessage)
    for (const listener of [...closeListeners]) {
      try {
        listener()
      } catch {
        // A consumer callback must not prevent other close handlers from running.
      }
    }
    closeListeners.clear()
  }
  // Frames that arrive before the protocol subscribes are held, so a peer that speaks first loses nothing.
  const receivers = new Set<(frame: string) => void>()
  let pending: Array<string> | undefined = []
  const onMessage = (event: { readonly data: unknown }): void => {
    if (closed) return
    if (typeof event.data !== 'string') {
      onClose()
      return
    }
    if (pending) pending.push(event.data)
    else for (const receive of [...receivers]) receive(event.data)
  }
  socket.addEventListener('message', onMessage)
  socket.addEventListener('close', onClose)
  socket.addEventListener('error', onClose)
  if (socket.readyState > OPEN) onClose()

  return {
    send: frame =>
      Effect.try({
        try: () => {
          if (closed || socket.readyState !== OPEN) throw new Error('closed')
          socket.send(frame)
        },
        catch: () => new RpcPortError({ code: closed ? 'closed' : 'send-failed' }),
      }),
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
    subscribeClose: listener =>
      Effect.sync(() => {
        if (closed) {
          listener()
          return () => undefined
        }
        closeListeners.add(listener)
        return () => {
          closeListeners.delete(listener)
        }
      }),
    close: () =>
      Effect.sync(() => {
        if (closed) return
        onClose()
        try {
          socket.close(1000)
        } catch {
          // The socket is already closing.
        }
      }),
  }
}
