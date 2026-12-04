import { parentPort, workerData } from 'node:worker_threads'

import * as NodeWorkerRunner from '@effect/platform-node/NodeWorkerRunner'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import { RpcServer, RpcWorker } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { LedgerViewReads } from '../../src/core/ports/ledger-view-reads.js'
import { openEngineRuntime } from '../../src/infrastructure/runtime/engine-runtime.js'
import { LedgerIngest } from '../../src/infrastructure/sqlite/ledger-repository.js'
import { DbWorkerContext } from '../../src/platform/electron/workers/context.js'
import type { DbWorkerData } from '../../src/platform/electron/workers/protocol.js'
import type { DbWorkerCall } from '../../src/platform/electron/workers/rpc-operations.js'
import { dbWorkerRpcServerLayer } from '../../src/platform/electron/workers/rpc-server.js'
import { WorkerRpcGroup } from '../../src/shared/rpc/worker.js'
import { buildFixtureCachedFile, FIXTURE_SOURCE_PATH } from './cached-file.js'

const port = parentPort
if (!port) throw new Error('native read-ordering fixture must run on a worker thread')

const init = workerData as DbWorkerData
const snapshotGate = Deferred.makeUnsafe<undefined, never>()
const serverLayer = dbWorkerRpcServerLayer({
  createContext: async emit => {
    const runtime = openEngineRuntime(init.dbPath)
    try {
      runtime.runSync(
        Effect.flatMap(LedgerIngest, ingest =>
          ingest.portIn({
            provider: 'opencode',
            envFingerprint: 'native-read-ordering',
            filePath: FIXTURE_SOURCE_PATH,
            verdict: 'new',
            cachedFile: buildFixtureCachedFile(),
          }),
        ),
      )

      const reads = runtime.runSync(LedgerViewReads)
      const getViewData = reads.getViewData.bind(reads)
      reads.getViewData = () =>
        getViewData().pipe(
          Effect.flatMap(data =>
            Effect.sync(() =>
              emit({
                event: 'scan:progress',
                manual: true,
                progress: { stage: 'parse', provider: 'native-read-ordering', total: data.overrides.length },
              }),
            ).pipe(Effect.andThen(Deferred.await(snapshotGate)), Effect.as(data)),
          ),
        )

      const context = new DbWorkerContext(init, emit, { runtime })
      return {
        dispatchEffect: (call: DbWorkerCall) =>
          context
            .dispatchEffect(call)
            .pipe(
              Effect.tap(() =>
                call.tag === 'models:setPrice' ? Deferred.succeed(snapshotGate, undefined) : Effect.void,
              ),
            ),
        close: () => context.close(),
      }
    } catch (error) {
      try {
        Effect.runSync(runtime.disposeEffect)
      } catch {
        // Preserve the initialization failure.
      }
      throw error
    }
  },
  onFatal: () => port.close(),
})

const program = Effect.scoped(
  Effect.gen(function* () {
    const protocol = yield* RpcServer.makeProtocolWorkerRunner.pipe(Effect.provide(NodeWorkerRunner.layer))
    yield* RpcWorker.initialMessage(Schema.Void).pipe(Effect.provideService(RpcServer.Protocol, protocol))
    return yield* RpcServer.make(WorkerRpcGroup, { disableTracing: true }).pipe(
      Effect.provideService(RpcServer.Protocol, protocol),
      Effect.provide(serverLayer),
    )
  }),
)

Effect.runPromise(program).catch(() => {
  process.exitCode = 1
})
