import { createServer } from 'node:http'

import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { SERVER_CAPABILITIES_PATH, SERVER_RPC_PATH, SERVER_RPC_PROTOCOL } from '@watchtower/shared/rpc/host'
import type { RpcMessagePort } from '@watchtower/shared/rpc/port-protocol'
import * as Cause from 'effect/Cause'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as FiberSet from 'effect/FiberSet'
import type { ServeError } from 'effect/http/HttpServerError'
import * as HttpServerRequest from 'effect/http/HttpServerRequest'
import * as HttpServerResponse from 'effect/http/HttpServerResponse'
import type * as Scope from 'effect/Scope'

import { socketMessagePort } from './socket-port.js'
import { roleForToken, type ServerConnectionRole, type ServerTokens } from './tokens.js'

/** Frames are bounded at 16 MiB by the RPC protocol; the socket allows the JSON envelope around one. */
const MAX_PAYLOAD_BYTES = 32 * 1024 * 1024

export interface ServerEndpointOptions<R> {
  readonly tokens: ServerTokens
  /** 0 picks a free port. */
  readonly port: number
  /** Serves one client connection until its port closes. */
  readonly serve: (port: RpcMessagePort, role: ServerConnectionRole) => Effect.Effect<void, never, R>
  /** Holds the shell's capability connection until its port closes. */
  readonly attachHost: (port: RpcMessagePort) => Effect.Effect<void, never, R>
}

/** The offered subprotocols: the fixed protocol name, then the connection's token. */
const offeredProtocols = (header: string | undefined): readonly string[] =>
  (header ?? '')
    .split(',')
    .map(value => value.trim())
    .filter(value => value.length > 0)

/** Logs a failed request or connection with its cause; the client only sees the status or the close. */
const logFailure =
  (op: 'connection' | 'request') =>
  (cause: Cause.Cause<unknown>): Effect.Effect<void> =>
    // Closing the endpoint interrupts its connections: that is their normal end.
    Cause.hasInterruptsOnly(cause)
      ? Effect.void
      : Effect.logError('server.endpoint.failed', cause).pipe(
          Effect.annotateLogs({ event: 'server.endpoint.failed', op }),
        )

/**
 * The server's one loopback endpoint (ADR 0060): WebSocket connections on `/rpc` (windows and the shell as a client)
 * and `/capabilities` (the shell serving its native capabilities), each authenticated by the token it offers as
 * its second subprotocol. Listens on 127.0.0.1 only and resolves the bound port.
 */
export const serveEndpoint = Effect.fnUntraced(function* <R>(
  options: ServerEndpointOptions<R>,
): Effect.fn.Return<number, ServeError, R | Scope.Scope> {
  const server = yield* NodeHttpServer.make(() => createServer(), {
    host: '127.0.0.1',
    port: options.port,
    // Every connection is a long-lived RPC socket that never ends by itself, and its own scope closes it. Closing the
    // endpoint therefore interrupts them at once (close code 1001): the WebSocket server does not track clients (its
    // close would wait for every client, which only closes after it) and the HTTP server does not wait for a drain.
    websocket: { maxPayload: MAX_PAYLOAD_BYTES, clientTracking: false },
    disablePreemptiveShutdown: true,
  })
  /** The open connections, once the endpoint serves. */
  const serving = yield* Deferred.make<FiberSet.FiberSet>()
  const app = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname
    if (pathname === '/health') return HttpServerResponse.text('ok')
    if (pathname !== SERVER_RPC_PATH && pathname !== SERVER_CAPABILITIES_PATH)
      return HttpServerResponse.empty({ status: 404 })
    const [protocol, token] = offeredProtocols(request.headers['sec-websocket-protocol'])
    if (protocol !== SERVER_RPC_PROTOCOL) return HttpServerResponse.empty({ status: 400 })
    const role = roleForToken(options.tokens, token)
    if (!role || (pathname === SERVER_CAPABILITIES_PATH && role !== 'host'))
      return HttpServerResponse.empty({ status: 401 })
    const connections = yield* Deferred.await(serving)
    const socket = yield* request.upgrade
    // The connection runs in the endpoint's set, so closing the endpoint interrupts it first (see below).
    const connection = yield* FiberSet.run(
      connections,
      Effect.scoped(
        Effect.flatMap(socketMessagePort(socket), port =>
          pathname === SERVER_CAPABILITIES_PATH ? options.attachHost(port) : options.serve(port, role),
        ),
      ).pipe(Effect.tapCause(logFailure('connection')), Effect.ignoreCause),
    )
    yield* Fiber.await(connection)
    return HttpServerResponse.empty()
  }).pipe(
    Effect.tapCause(logFailure('request')),
    Effect.catchCause(() => Effect.succeed(HttpServerResponse.empty({ status: 500 }))),
  )
  yield* server.serve(app)
  // Made after serving, so its finalizer runs before the server's own: the open connections are interrupted
  // before the HTTP server, which otherwise waits for its request fibers, closes.
  yield* Deferred.succeed(serving, yield* FiberSet.make())
  const address = server.address
  return address._tag === 'UnixPathAddress' ? options.port : address.port
})
