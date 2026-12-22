import * as NodeWorkerRunner from '@effect/platform-node/NodeWorkerRunner'
import { readProcessAppPathsEffect } from '@watchtower/infrastructure/config/environment'
import { openEngineRuntime } from '@watchtower/infrastructure/runtime/engine-runtime'
import { WorkerRpcGroup } from '@watchtower/shared/rpc/worker'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import { RpcServer, RpcWorker } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { DbWorkerContext, type DbWorkerDeps, type DbWorkerEmit } from './context.js'
import { makeWorkerOperationalLogSink } from './operational-log-sink.js'
import type { DbWorkerData } from './protocol.js'
import { dbWorkerRpcServerLayer } from './rpc-server.js'

export interface DbWorkerContextBootstrapDependencies {
  readonly openRuntime: typeof openEngineRuntime
  readonly makeContext: (init: DbWorkerData, emit: DbWorkerEmit, deps: DbWorkerDeps) => DbWorkerContext
  readonly makeLogSink: typeof makeWorkerOperationalLogSink
}

const defaultDependencies: DbWorkerContextBootstrapDependencies = {
  openRuntime: openEngineRuntime,
  makeContext: (init, emit, deps) => new DbWorkerContext(init, emit, deps),
  makeLogSink: makeWorkerOperationalLogSink,
}

/** Disposes the runtime when building the context fails, so the ledger is not left open. */
export function createDbWorkerContext(
  init: DbWorkerData,
  emit: DbWorkerEmit,
  overrides: Partial<DbWorkerContextBootstrapDependencies> = {},
): Effect.Effect<DbWorkerContext, unknown> {
  return Effect.uninterruptible(
    Effect.gen(function* () {
      const dependencies = { ...defaultDependencies, ...overrides }
      const logSink = yield* Effect.sync(() => dependencies.makeLogSink(emit))
      const runtime = yield* Effect.try({
        try: () =>
          dependencies.openRuntime(init.dbPath, logSink, undefined, init.appPaths ? { appPaths: init.appPaths } : {}),
        catch: error => error,
      })
      const context = yield* Effect.exit(
        Effect.try({
          try: () => dependencies.makeContext(init, emit, { runtime }),
          catch: error => error,
        }),
      )
      if (Exit.isSuccess(context)) return context.value

      // The construction cause wins even if the cleanup also fails.
      yield* Effect.exit(runtime.disposeEffect)
      return yield* Effect.failCause(context.cause)
    }),
  )
}

type RunContextEffect = <A, E>(effect: Effect.Effect<A, E>) => Promise<A>

export function dbWorkerServerProgram(
  init: DbWorkerData,
  runContextEffect: RunContextEffect,
): Effect.Effect<never, unknown> {
  return Effect.scoped(
    Effect.gen(function* () {
      // Main passes the paths it read; only a fixture without them reads the environment here.
      const appPaths = init.appPaths ?? (yield* readProcessAppPathsEffect(init.cacheDir))
      const worker: DbWorkerData = { ...init, appPaths }

      const protocol = yield* RpcServer.makeProtocolWorkerRunner.pipe(Effect.provide(NodeWorkerRunner.layer))
      yield* RpcWorker.initialMessage(Schema.Void).pipe(Effect.provideService(RpcServer.Protocol, protocol))

      const handlers = dbWorkerRpcServerLayer({
        createContext: emit => runContextEffect(createDbWorkerContext(worker, emit)),
        onFatal: () => {
          // The main-side supervisor terminates the worker, after the failure has crossed the RPC
          // boundary.
          process.exitCode = 1
        },
      })

      // Its span would run on this program's default tracer, which drops it;
      // `DbWorkerContext.dispatchEffect` traces each request instead.
      return yield* RpcServer.make(WorkerRpcGroup, { disableTracing: true }).pipe(
        Effect.provideService(RpcServer.Protocol, protocol),
        Effect.provide(handlers),
      )
    }),
  )
}
