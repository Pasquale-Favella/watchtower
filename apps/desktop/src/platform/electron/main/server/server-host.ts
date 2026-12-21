import {
  HostCapabilityRpcGroup,
  SERVER_CAPABILITIES_PATH,
  SERVER_RPC_PATH,
  SERVER_RPC_PROTOCOL,
  ServerHostRpcGroup,
} from '@watchtower/shared/rpc/host'
import { clientProtocolLayer, serverProtocolLayer } from '@watchtower/shared/rpc/port-protocol'
import { rpcMessagePortFromWebSocket } from '@watchtower/shared/rpc/websocket-port'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import type * as Rpc from 'effect/rpc/Rpc'
import * as RpcClient from 'effect/rpc/RpcClient'
import type { RpcClientError } from 'effect/rpc/RpcClientError'
import type * as RpcGroup from 'effect/rpc/RpcGroup'
import * as RpcServer from 'effect/rpc/RpcServer'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'

export type ServerHostClient = RpcClient.FromGroup<typeof ServerHostRpcGroup, RpcClientError>

/** The shell's client of the Watchtower server (ADR 0060): scans from the tray, Task checks, the updater status. */
export class ServerHost extends Context.Service<ServerHost, ServerHostClient>()('watchtower/main/ServerHost') {}

export class ServerConnectionError extends Schema.TaggedError<ServerConnectionError>()('ServerConnectionError', {
  path: Schema.String,
}) {}

/** How long the shell waits for one of its connections to open. */
const OPEN_TIMEOUT_MS = 10_000

/** Opens one authenticated WebSocket to the server and closes it with the scope. */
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
  /** Settles when either connection closes: the server went away. */
  readonly closed: Effect.Effect<undefined>
}

/**
 * Attaches the shell to a running server: a client of its host group, and the server of the native capabilities on
 * the second connection. Both close with the scope.
 */
export const connectServerHost = Effect.fn('connectServerHost')(function* <R>(
  port: number,
  token: string,
  capabilities: Layer.Layer<Rpc.ToHandler<RpcGroup.Rpcs<typeof HostCapabilityRpcGroup>>, never, R>,
) {
  const rpcSocket = yield* openSocket(port, SERVER_RPC_PATH, token)
  const rpcPort = rpcMessagePortFromWebSocket(rpcSocket)
  // The protocol lives in the caller's scope: providing it to `make` alone would close the port right after.
  const protocol = yield* Layer.build(clientProtocolLayer(rpcPort))
  const client = yield* RpcClient.make(ServerHostRpcGroup).pipe(Effect.provideContext(protocol))

  const capabilitySocket = yield* openSocket(port, SERVER_CAPABILITIES_PATH, token)
  const capabilityPort = rpcMessagePortFromWebSocket(capabilitySocket)
  yield* RpcServer.make(HostCapabilityRpcGroup, { disableTracing: true, disableFatalDefects: true }).pipe(
    Effect.provide(capabilities),
    Effect.provide(serverProtocolLayer(capabilityPort)),
    Effect.forkScoped,
  )

  const closed = Effect.callback<undefined>(resume => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      resume(Effect.succeed(undefined))
    }
    const stops = [rpcPort, capabilityPort].map(port => Effect.runSync(port.subscribeClose(finish)))
    return Effect.sync(() => stops.forEach(stop => stop()))
  })
  return { client, closed } satisfies ServerHostConnection
})
