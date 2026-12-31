import {
  HostCapabilityRpcGroup,
  SERVER_CAPABILITIES_PATH,
  SERVER_RPC_PATH,
  ServerHostRpcGroup,
} from '@watchtower/shared/rpc/host'
import { clientProtocolLayer, serverProtocolLayer } from '@watchtower/shared/rpc/port-protocol'
import { openServerSocket } from '@watchtower/shared/rpc/server-socket'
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

export type ServerHostClient = RpcClient.FromGroup<typeof ServerHostRpcGroup, RpcClientError>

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
  const rpcSocket = yield* openServerSocket(port, SERVER_RPC_PATH, token)
  const rpcPort = rpcMessagePortFromWebSocket(rpcSocket)
  // Built in the caller's scope: providing it to `make` alone would close the port right after.
  const protocol = yield* Layer.build(clientProtocolLayer(rpcPort))
  const client = yield* RpcClient.make(ServerHostRpcGroup).pipe(Effect.provideContext(protocol))

  const capabilitySocket = yield* openServerSocket(port, SERVER_CAPABILITIES_PATH, token)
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
