import * as NodeWorkerRunner from '@effect/platform-node/NodeWorkerRunner'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import { RpcServer, RpcWorker } from 'effect/rpc'
import * as Schema from 'effect/Schema'
import * as Scope from 'effect/Scope'

import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { DamagedDatabase } from '@watchtower/infrastructure/sqlite/owned-store'
import { WorkspaceStoreLive } from '@watchtower/infrastructure/sqlite/workspace/workspace-store'
import {
  WORKSPACE_WORKER_REQUEST_CAPACITY,
  WorkspaceWorkerRpcGroup,
  workspaceWorkerDataSchema,
} from '@watchtower/shared/rpc/workspace-worker'
import { reportWorkspaceWorkerFailure } from '@/platform/electron/workers/workspace/failure-report.js'
import {
  damagedWorkspaceWorkerRpcServerLayer,
  workspaceWorkerRpcServerLayer,
} from '@/platform/electron/workers/workspace/rpc-server.js'

const decodeWorkspaceWorkerData = Schema.decodeUnknownEffect(workspaceWorkerDataSchema)

export function workspaceWorkerServerProgram(init: unknown): Effect.Effect<never, unknown> {
  return Effect.scoped(
    Effect.gen(function* () {
      const { filename } = yield* decodeWorkspaceWorkerData(init)
      const protocol = yield* RpcServer.makeProtocolWorkerRunner.pipe(Effect.provide(NodeWorkerRunner.layer))
      yield* RpcWorker.initialMessage(Schema.Void).pipe(Effect.provideService(RpcServer.Protocol, protocol))

      const rootScope = yield* Effect.scope
      const sqlScope = yield* Scope.fork(rootScope)
      const onShutdown = Scope.close(sqlScope, Exit.void)
      // A damaged file is not retried and must not read as a crashed worker: the worker stays up and answers the
      // handshake with `database-damaged`. Every other open failure still ends the worker.
      const store = yield* Layer.buildWithScope(WorkspaceStoreLive({ filename }), sqlScope).pipe(
        Effect.map(context => Context.get(context, WorkspaceStore)),
        Effect.catchIf(
          error => error instanceof DamagedDatabase,
          () => Effect.succeed(undefined),
        ),
      )
      const handlers = store
        ? workspaceWorkerRpcServerLayer({ store, onShutdown, onFailure: reportWorkspaceWorkerFailure })
        : damagedWorkspaceWorkerRpcServerLayer(onShutdown)

      // Tracing stays off: this isolate has no Operational log sink or tracer, so a
      // request span would be built and dropped by the native tracer. A failed request
      // reports its cause to main through `reportWorkspaceWorkerFailure` instead.
      return yield* RpcServer.make(WorkspaceWorkerRpcGroup, {
        concurrency: WORKSPACE_WORKER_REQUEST_CAPACITY,
        disableTracing: true,
      }).pipe(Effect.provideService(RpcServer.Protocol, protocol), Effect.provide(handlers))
    }),
  )
}
