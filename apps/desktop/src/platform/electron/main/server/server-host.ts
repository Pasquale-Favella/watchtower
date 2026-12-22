import {
  HostCapabilityRpcGroup,
  SERVER_CAPABILITIES_PATH,
  SERVER_RPC_PATH,
  SERVER_RPC_PROTOCOL,
  ServerHostRpcGroup,
} from '@watchtower/shared/rpc/host'
import { clientProtocolLayer, serverProtocolLayer } from '@watchtower/shared/rpc/port-protocol'
import { rpcMessagePortFromWebSocket } from '@watchtower/shared/rpc/websocket-port'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import type * as Rpc from 'effect/rpc/Rpc'
import * as RpcClient from 'effect/rpc/RpcClient'
import type { RpcClientError } from 'effect/rpc/RpcClientError'
import type * as RpcGroup from 'effect/rpc/RpcGroup'
import * as RpcServer from 'effect/rpc/RpcServer'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'

export type ServerHostClient = RpcClient.FromGroup<typeof ServerHostRpcGroup, RpcClientError>

export class ServerConnectionError extends Schema.TaggedError<ServerConnectionError>()('ServerConnectionError', {
  path: Schema.String,
}) {}

const OPEN_TIMEOUT_MS = 10_000

const openSocket = (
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

export interface ServerHostConnection {
  readonly client: ServerHostClient
  readonly closed: Effect.Effect<undefined>
}

/**
 * Both connections close with the scope: the shell is a client of the server's host group and serves the native
 * capabilities on the second one.
 */
export const connectServerHost = Effect.fn('connectServerHost')(function* <R>(
  port: number,
  token: string,
  capabilities: Layer.Layer<Rpc.ToHandler<RpcGroup.Rpcs<typeof HostCapabilityRpcGroup>>, never, R>,
) {
  const rpcSocket = yield* openSocket(port, SERVER_RPC_PATH, token)
  const rpcPort = rpcMessagePortFromWebSocket(rpcSocket)
  // Built in the caller's scope: providing it to `make` alone would close the port right after.
  const protocol = yield* Layer.build(clientProtocolLayer(rpcPort))
  const client = yield* RpcClient.make(ServerHostRpcGroup).pipe(Effect.provideContext(protocol))

  const capabilitySocket = yield* openSocket(port, SERVER_CAPABILITIES_PATH, token)
  const capabilityPort = rpcMessagePortFromWebSocket(capabilitySocket)
  yield* RpcServer.make(HostCapabilityRpcGroup, { disableTracing: true, disableFatalDefects: true }).pipe(
    Effect.provide(capabilities),
    Effect.provide(serverProtocolLayer(capabilityPort)),
    Effect.forkScoped,
  )

  const closed = yield* Deferred.make<undefined>()
  for (const port of [rpcPort, capabilityPort])
    yield* Effect.acquireRelease(
      port.subscribeClose(() => Deferred.doneUnsafe(closed, Exit.succeed(undefined))),
      unsubscribe => Effect.sync(unsubscribe),
    )
  return { client, closed: Deferred.await(closed) } satisfies ServerHostConnection
})
