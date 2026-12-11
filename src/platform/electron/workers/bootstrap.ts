import * as NodeWorkerRunner from '@effect/platform-node/NodeWorkerRunner'
import * as ConfigProvider from 'effect/ConfigProvider'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import { RpcServer, RpcWorker } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { WorkerRpcGroup } from '@/shared/rpc/worker.js'
import { initAppPaths, readAppPathsEffect } from '@/infrastructure/config/environment.js'
import { openEngineRuntime } from '@/infrastructure/runtime/engine-runtime.js'
import { DbWorkerContext, type DbWorkerDeps, type DbWorkerEmit } from '@/platform/electron/workers/context.js'
import { makeWorkerOperationalLogSink } from '@/platform/electron/workers/operational-log-sink.js'
import type { DbWorkerData } from '@/platform/electron/workers/protocol.js'
import { dbWorkerRpcServerLayer } from '@/platform/electron/workers/rpc-server.js'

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

/** Creates the sole worker runtime/context and closes its SQL driver on context construction failure. */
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
        try: () => dependencies.openRuntime(init.dbPath, logSink),
        catch: error => error,
      })
      const context = yield* Effect.exit(
        Effect.try({
          try: () => dependencies.makeContext(init, emit, { runtime }),
          catch: error => error,
        }),
      )
      if (Exit.isSuccess(context)) return context.value

      // Keep cleanup masked and preserve the construction cause if cleanup also fails.
      yield* Effect.exit(runtime.disposeEffect)
      return yield* Effect.failCause(context.cause)
    }),
  )
}

type RunContextEffect = <A, E>(effect: Effect.Effect<A, E>) => Promise<A>

/** Worker-thread root using the official Effect NodeWorkerRunner RPC protocol. */
export function dbWorkerServerProgram(
  init: DbWorkerData,
  runContextEffect: RunContextEffect,
): Effect.Effect<never, unknown> {
  return Effect.scoped(
    Effect.gen(function* () {
      // Main passes its AppConfig paths; only a fixture without them reads the environment here.
      const appPaths =
        init.appPaths ??
        (yield* readAppPathsEffect(init.cacheDir).pipe(
          Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ preserveEmptyStrings: true })),
        ))
      yield* Effect.sync(() => initAppPaths(appPaths))

      const protocol = yield* RpcServer.makeProtocolWorkerRunner.pipe(Effect.provide(NodeWorkerRunner.layer))
      yield* RpcWorker.initialMessage(Schema.Void).pipe(Effect.provideService(RpcServer.Protocol, protocol))

      const handlers = dbWorkerRpcServerLayer({
        createContext: emit => runContextEffect(createDbWorkerContext(init, emit)),
        onFatal: () => {
          // The main-side worker supervisor owns termination after the typed
          // stream or readiness failure has crossed the RPC boundary.
          process.exitCode = 1
        },
      })

      // The built-in server span stays off: it would run on this program's default
      // tracer, which drops it. Each request is traced instead inside the worker
      // runtime (`DbWorkerContext.dispatchEffect`), whose Operational tracer files
      // `rpc.worker.<tag>` at debug like the main RpcInstrumentation spans.
      return yield* RpcServer.make(WorkerRpcGroup, { disableTracing: true }).pipe(
        Effect.provideService(RpcServer.Protocol, protocol),
        Effect.provide(handlers),
      )
    }),
  )
}
