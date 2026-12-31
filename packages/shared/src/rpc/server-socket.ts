import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'

import { SERVER_RPC_PROTOCOL } from './host.js'

export class ServerConnectionError extends Schema.TaggedError<ServerConnectionError>()('ServerConnectionError', {
  path: Schema.String,
}) {}

const OPEN_TIMEOUT_MS = 10_000

/** Open for the lifetime of the scope. */
export const openServerSocket = (
  port: number,
  path: string,
  token: string,
): Effect.Effect<WebSocket, ServerConnectionError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.callback<WebSocket, ServerConnectionError>(resume => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, [SERVER_RPC_PROTOCOL, token])
      const fail = () => resume(Effect.fail(new ServerConnectionError({ path })))
      socket.addEventListener('open', () => {
        socket.removeEventListener('error', fail)
        socket.removeEventListener('close', fail)
        resume(Effect.succeed(socket))
      })
      socket.addEventListener('error', fail)
      socket.addEventListener('close', fail)
      return Effect.sync(() => socket.close())
    }).pipe(
      Effect.timeoutOrElse({
        duration: OPEN_TIMEOUT_MS,
        orElse: () => Effect.fail(new ServerConnectionError({ path })),
      }),
    ),
    socket => Effect.sync(() => socket.close(1000)),
  )
