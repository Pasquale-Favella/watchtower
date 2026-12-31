import { SERVER_ENDPOINT_FILE, SERVER_RPC_PATH, serverEndpointFileSchema } from '@watchtower/shared/rpc/host'
import { PairedBrowsersRpcGroup } from '@watchtower/shared/rpc/paired-browsers'
import { clientProtocolLayer } from '@watchtower/shared/rpc/port-protocol'
import { openServerSocket } from '@watchtower/shared/rpc/server-socket'
import { rpcMessagePortFromWebSocket } from '@watchtower/shared/rpc/websocket-port'
import { WorkspaceRpcGroup } from '@watchtower/shared/rpc/workspace'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Path from 'effect/Path'
import * as RpcClient from 'effect/rpc/RpcClient'
import type { RpcClientError } from 'effect/rpc/RpcClientError'
import * as Schema from 'effect/Schema'

import { CliFailure } from './failure.js'

const ServerRpcGroup = WorkspaceRpcGroup.merge(PairedBrowsersRpcGroup)

/** The calls this command makes to a running server. */
export class WorkspaceClient extends Context.Service<
  WorkspaceClient,
  RpcClient.FromGroup<typeof ServerRpcGroup, RpcClientError>
>()('watchtower/cli/WorkspaceClient') {}

const decodeEndpointFile = Schema.decodeUnknownEffect(Schema.fromJsonString(serverEndpointFileSchema))

const notRunning = new CliFailure({
  message: 'No Watchtower server is running here. Start one with "watchtower serve".',
  exit: 'notRunning',
})

export const isAlive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

export const readEndpoint = Effect.fn('WorkspaceClient.readEndpoint')(function* (dataDir: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return yield* fs.readFileString(path.join(dataDir, SERVER_ENDPOINT_FILE)).pipe(
    Effect.flatMap(decodeEndpointFile),
    Effect.mapError(() => notRunning),
  )
})

/** Also true while the server is stopping. */
export const isServerProcessAlive = (dataDir: string) =>
  readEndpoint(dataDir).pipe(
    Effect.map(({ pid }) => isAlive(pid)),
    Effect.orElseSucceed(() => false),
  )

/** Open for the lifetime of the scope. */
export const connectToServer = Effect.fn('WorkspaceClient.connect')(function* (dataDir: string) {
  const endpoint = yield* readEndpoint(dataDir)
  // A crashed server leaves its file behind, and another program may have its port since.
  if (!isAlive(endpoint.pid)) return yield* notRunning
  const socket = yield* openServerSocket(endpoint.port, SERVER_RPC_PATH, endpoint.token).pipe(
    Effect.mapError(() => notRunning),
  )
  return { port: rpcMessagePortFromWebSocket(socket), appVersion: endpoint.appVersion }
})

/** Connects to the server whose endpoint file is in the data directory. */
export const WorkspaceClientLive = (dataDir: string) =>
  Layer.effect(
    WorkspaceClient,
    Effect.gen(function* () {
      const { port } = yield* connectToServer(dataDir)
      const protocol = yield* Layer.build(clientProtocolLayer(port))
      return yield* RpcClient.make(ServerRpcGroup, { disableTracing: true }).pipe(Effect.provideContext(protocol))
    }),
  )
