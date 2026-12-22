import { homedir } from 'node:os'
import { join } from 'node:path'

import { HarnessSnapshot } from '@watchtower/infrastructure/agent-harnesses/snapshot'
import {
  closeOperationalLog,
  initOperationalLog,
  logCodeFor,
  safeLogOperationalEvent,
} from '@watchtower/infrastructure/logging/operational-log'
import { RpcInstrumentationLive } from '@watchtower/infrastructure/rpc/rpc-instrumentation'
import {
  closeMainResources,
  MAIN_RESOURCE_BUDGETS,
  type MainResourcePhaseReport,
  MainResourcesUnconfirmed,
  shutdownPhaseRecord,
  startHarnessSnapshotStop,
} from '@watchtower/infrastructure/runtime/quit-coordinator'
import { nativePromptPathSearch } from '@watchtower/infrastructure/workspace/prompt-native-search'
import {
  ServerApplicationRpcGroup,
  ServerBeaconRpcGroup,
  ServerPanelRpcGroup,
} from '@watchtower/shared/rpc/application'
import {
  HostCapabilityRpcGroup,
  type ServerBootstrap,
  type ServerFatalCode,
  ServerHostRpcGroup,
} from '@watchtower/shared/rpc/host'
import { clientProtocolLayer, type RpcMessagePort, serverProtocolLayer } from '@watchtower/shared/rpc/port-protocol'
import { LedgerUnavailable } from '@watchtower/shared/schemas/ledger-status'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as RpcClient from 'effect/rpc/RpcClient'
import * as RpcServer from 'effect/rpc/RpcServer'
import * as Scope from 'effect/Scope'

import { createNativeApplicationCapabilities } from './application/native-capabilities.js'
import { HostCapabilities } from './host/host-capabilities.js'
import { LedgerWorker } from './ledger-worker.js'
import { LocalLedgerMcp } from './mcp/local-ledger-mcp.js'
import { createLedgerMcpQueries } from './mcp/query-api.js'
import { analyticsHandlers, configHandlers } from './rpc/handlers.js'
import { hostHandlers } from './rpc/host-handlers.js'
import { lifecycleHandlers, LifecycleHub } from './rpc/lifecycle.js'
import { nativeHandlers } from './rpc/native-handlers.js'
import { makeServerRuntime } from './server-runtime.js'
import { ShutdownGate } from './shutdown-gate.js'
import { serveEndpoint } from './transport/endpoint.js'
import type { ServerConnectionRole } from './transport/tokens.js'
import { DbWorkerLive } from './workers/db-worker.js'

/**
 * The Watchtower server (ADR 0060): the usage ledger and its db-worker, the Workspace engine and its workers, the
 * harnesses and the local MCP endpoints, behind one authenticated loopback endpoint. It needs no Electron: the desktop
 * shell launches it as a child process and attaches as its host, offering the native capabilities (secret store,
 * dialogs, the Workspace browser) over a second connection. A server without a shell runs with those unavailable.
 */
export interface ServerOptions {
  readonly bootstrap: ServerBootstrap
  /** 0 picks a free port. */
  readonly port: number
  /** A desktop shell will attach: capability calls wait for it instead of failing at once. */
  readonly expectHost: boolean
  /** The endpoint listens; the bound port. */
  readonly onListening: (port: number) => void
  /** A boot failure the server cannot recover from; it shuts down after reporting it. */
  readonly onFatal: (code: ServerFatalCode) => void
}

export interface RunningServer {
  /** Graceful shutdown: refuses new work, drains connections, closes the workers and the runtime. Idempotent. */
  readonly shutdown: () => Promise<void>
  /** Settles once the shutdown finished. */
  readonly closed: Promise<void>
}

/** Window connections get this long to unwind before the data plane closes under them. */
const CONNECTION_DRAIN_MS = 1_500
/** The native file search runs indexer and watcher threads; the process must not exit while they run. */
const NATIVE_SEARCH_DISPOSE_MS = 3_000
/** The harness snapshot stops from the start of the shutdown until the producers phase would end at the latest. */
const HARNESS_SNAPSHOT_STOP_MS = CONNECTION_DRAIN_MS + NATIVE_SEARCH_DISPOSE_MS + MAIN_RESOURCE_BUDGETS.producersMs

function logShutdownPhases(phases: ReadonlyArray<MainResourcePhaseReport>): void {
  for (const report of phases) {
    const record = shutdownPhaseRecord(report, error => logCodeFor(error))
    safeLogOperationalEvent(record.level, 'app.shutdown.phase', record.fields)
  }
}

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const { bootstrap } = options
  const dataDir = bootstrap.dataDir
  try {
    // Stdout carries the launcher's JSON lines; the development echo goes to stderr.
    await initOperationalLog({ logDir: join(dataDir, 'logs'), isPackaged: bootstrap.isPackaged, echoTo: 'stderr' })
  } catch {
    /* logging must never break boot */
  }

  const { runtime, AppRpcHandlers } = makeServerRuntime(options)

  // The data plane boots first: the worker owns the ledger from here on — requests queue on its port until its
  // synchronous init finishes.
  const ledger = await runtime.runPromise(LedgerWorker)
  const db = await runtime.runPromise(ledger.start)
  const appRpc = await runtime.runPromise(AppRpcHandlers)
  const hostCapabilities = await runtime.runPromise(HostCapabilities)
  const shutdownGate = await runtime.runPromise(ShutdownGate)
  const dbWorker = DbWorkerLive(db.rpc)
  const ledgerQueries = createLedgerMcpQueries(db)
  const nativeCapabilities = createNativeApplicationCapabilities({
    workerReady: ledger.awaitReady,
    ledgerQueries,
    requestCsvFolder: outputPath => db.call({ tag: 'export:csv', payload: { outputPath } }),
    version: bootstrap.appVersion,
    skillDirectory: join(homedir(), '.agents', 'skills'),
    exportDirectory: () => bootstrap.documentsDir,
    showSaveDialog: request => runtime.runPromise(hostCapabilities.saveDialog(request)),
  })
  // The application's handlers are built once (AppRpcHandlers). These are built per connection with the role's.
  const sharedHandlers = Layer.mergeAll(
    configHandlers(
      Effect.flatMap(LifecycleHub, hub => hub.currentConfigRevision),
      Effect.flatMap(LifecycleHub, hub => hub.currentLedgerGeneration),
    ),
    lifecycleHandlers,
    nativeHandlers(nativeCapabilities),
  )

  const shutdownRequested = Effect.runSync(Deferred.make<undefined>())
  const requestShutdown = Effect.asVoid(Deferred.succeed(shutdownRequested, undefined))

  /** Serves one authenticated connection until its port closes. */
  const serveConnection = (port: RpcMessagePort, role: ServerConnectionRole) =>
    Effect.scoped(
      Effect.gen(function* () {
        const closed = yield* Deferred.make<undefined>()
        yield* Effect.acquireRelease(
          port.subscribeClose(() => Deferred.doneUnsafe(closed, Exit.succeed(undefined))),
          unsubscribe => Effect.sync(unsubscribe),
        )
        const handlers = Layer.mergeAll(analyticsHandlers(role === 'panel' ? 'panel' : 'app'), sharedHandlers).pipe(
          Layer.provide(dbWorker),
        )
        // RpcInstrumentation opens each request's span with its group and method, so the server's own span, which
        // would add a second record per request and only knows the method, stays off.
        const rpcOptions = { disableTracing: true, disableFatalDefects: true } as const
        const provideHandlers = Effect.provide(
          Layer.mergeAll(handlers, serverProtocolLayer(port), RpcInstrumentationLive),
        )
        const program = (() => {
          switch (role) {
            case 'app':
              return Effect.flatMap(appRpc.context, shared =>
                RpcServer.make(ServerApplicationRpcGroup, rpcOptions).pipe(Effect.provide(shared)),
              ).pipe(provideHandlers)
            case 'panel':
              return RpcServer.make(ServerPanelRpcGroup, rpcOptions).pipe(provideHandlers)
            case 'beacon':
              return RpcServer.make(ServerBeaconRpcGroup, rpcOptions).pipe(provideHandlers)
            case 'host':
              return RpcServer.make(ServerHostRpcGroup, rpcOptions).pipe(
                Effect.provide(hostHandlers({ shutdown: requestShutdown })),
                provideHandlers,
              )
          }
        })()
        yield* Effect.raceFirst(program, Deferred.await(closed))
      }),
    )

  /** Holds the shell's capability connection: the server is its RPC client until the port closes. */
  const attachHost = (port: RpcMessagePort) =>
    Effect.scoped(
      Effect.gen(function* () {
        const closed = yield* Deferred.make<undefined>()
        yield* Effect.acquireRelease(
          port.subscribeClose(() => Deferred.doneUnsafe(closed, Exit.succeed(undefined))),
          unsubscribe => Effect.sync(unsubscribe),
        )
        // The protocol lives in this connection's scope: providing it to `make` alone would close the port right after.
        const protocol = yield* Layer.build(clientProtocolLayer(port))
        const client = yield* RpcClient.make(HostCapabilityRpcGroup).pipe(Effect.provideContext(protocol))
        yield* hostCapabilities.attach(client)
        safeLogOperationalEvent('info', 'server.host.attached', {})
        yield* Deferred.await(closed)
        safeLogOperationalEvent('info', 'server.host.detached', {})
      }),
    )

  /** Closing it closes the endpoint and every connection, the shell's capability connection included. */
  const endpointScope = Effect.runSync(Scope.make())
  const port = await runtime.runPromise(
    serveEndpoint({ tokens: bootstrap.tokens, port: options.port, serve: serveConnection, attachHost }).pipe(
      Scope.provide(endpointScope),
    ),
  )
  safeLogOperationalEvent('info', 'server.listening', {})
  options.onListening(port)

  /** The delayed harness-snapshot detection fiber: interrupted on shutdown. */
  const harnessSnapshotStartup = runtime.runFork(
    Effect.flatMap(HarnessSnapshot, snapshot =>
      Effect.sleep(Duration.millis(1500)).pipe(
        Effect.andThen(snapshot.start()),
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => snapshot.shutdown()),
      ),
    ).pipe(Effect.catchCause(() => Effect.void)),
  )

  // Prewarm the local MCP endpoint after the data worker is ready when requested.
  const prewarmLedgerMcp = Effect.gen(function* () {
    const startupMode = yield* Effect.tryPromise(() => db.call({ tag: 'ledger-mcp:startup:get', payload: undefined }))
    if (startupMode === 'at-launch') yield* (yield* LocalLedgerMcp).connection(ledgerQueries)
  }).pipe(
    Effect.catchCause(cause =>
      Effect.sync(() =>
        safeLogOperationalEvent('error', 'boot.error', { code: logCodeFor(Cause.squash(cause), 'prewarm-failed') }),
      ),
    ),
  )
  // A damaged ledger file does not stop the server: LedgerWorker logs it once, Workspace runs as usual and the ledger
  // screens offer the rebuild. Any other boot failure cannot heal — report it once and shut down instead of serving
  // errors forever. The worker is never respawned in that case (client policy).
  const bootFailed = (cause: Cause.Cause<unknown>): Effect.Effect<void> => {
    const error = Cause.squash(cause)
    if (Cause.hasInterruptsOnly(cause) || error instanceof LedgerUnavailable) return Effect.void
    return Effect.sync(() => {
      const code = logCodeFor(error, 'boot-failed')
      safeLogOperationalEvent('error', 'boot.error', { code })
      safeLogOperationalEvent('error', 'worker.error', { op: 'worker', code }, 'worker')
      options.onFatal('boot-failed')
    }).pipe(Effect.andThen(requestShutdown))
  }
  runtime.runFork(
    Effect.matchCauseEffect(ledger.awaitReady, {
      onFailure: bootFailed,
      onSuccess: () =>
        Effect.sync(() => {
          safeLogOperationalEvent('info', 'boot.ready', {})
          safeLogOperationalEvent('info', 'worker.ready', {}, 'worker')
        }).pipe(Effect.andThen(prewarmLedgerMcp)),
    }),
  )

  /** Waits for one step of the shutdown up to its budget and records how it went beside the resource phases. A step
   *  that misses its budget keeps running unobserved. */
  const timedPhase = Effect.fnUntraced(function* (
    op: string,
    work: Effect.Effect<unknown, unknown>,
    deadlineMs: number,
  ) {
    const started = yield* Clock.currentTimeMillis
    const fiber = yield* Effect.forkDetach(work)
    const settled = Option.isSome(yield* Effect.timeoutOption(Fiber.await(fiber), deadlineMs))
    const durationMs = (yield* Clock.currentTimeMillis) - started
    safeLogOperationalEvent(settled ? 'debug' : 'warn', 'app.shutdown.phase', {
      op,
      durationMs,
      outcome: settled ? 'success' : 'failed',
      ...(settled ? {} : { code: 'deadline' }),
    })
  })

  /** Closes the workers and the runtime, each phase under its budget; fails when one did not confirm. */
  const closeResources = async (harnessSnapshot: ReturnType<typeof startHarnessSnapshotStop>): Promise<void> => {
    try {
      logShutdownPhases(
        await closeMainResources({
          stopLedgerMcp: () => runtime.runPromise(Effect.flatMap(LocalLedgerMcp, local => local.shutdown())),
          harnessSnapshot,
          stopWorker: () => runtime.runPromise(ledger.shutdown),
          disposeRuntime: () => runtime.dispose(),
        }),
      )
    } catch (error) {
      const unconfirmed = error instanceof MainResourcesUnconfirmed ? error.unconfirmed : []
      if (error instanceof MainResourcesUnconfirmed) logShutdownPhases(error.phases)
      safeLogOperationalEvent('error', 'app.shutdown', {
        outcome: 'failed',
        code: logCodeFor(error, 'resources-unconfirmed'),
        // Which phases did not confirm and the longest of their waits; each one's own record precedes this one.
        label: unconfirmed.map(report => report.phase).join(','),
        count: unconfirmed.length,
        durationMs: Math.max(0, ...unconfirmed.map(report => report.durationMs)),
      })
      throw error
    }
  }

  // Runs outside the runtime it disposes.
  const shutdown = Effect.gen(function* () {
    // From here on no agent or CLI process starts: guarded work in flight (connection inspections, probes) is
    // interrupted and new spawns are refused, so nothing started after the shutdown began counts against its budgets.
    yield* shutdownGate.begin
    // The endpoint closes next and the shell with it: nothing may wait for it to attach again.
    yield* hostCapabilities.close
    const harnessSnapshot = startHarnessSnapshotStop(
      () => runtime.runPromise(Fiber.interrupt(harnessSnapshotStartup)),
      HARNESS_SNAPSHOT_STOP_MS,
    )
    yield* timedPhase('connections', Scope.close(endpointScope, Exit.void), CONNECTION_DRAIN_MS)
    yield* timedPhase(
      'prompt-path-search',
      Effect.promise(() => nativePromptPathSearch.dispose()),
      NATIVE_SEARCH_DISPOSE_MS,
    )
    yield* Effect.tryPromise({ try: () => closeResources(harnessSnapshot), catch: error => error })
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        try {
          closeOperationalLog()
        } catch {
          /* best effort */
        }
      }),
    ),
  )
  const closed = Effect.runPromise(Effect.andThen(Deferred.await(shutdownRequested), shutdown))
  return {
    shutdown: () => {
      Effect.runSync(requestShutdown)
      return closed
    },
    closed,
  }
}
