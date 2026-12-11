import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Ref from 'effect/Ref'
import * as Semaphore from 'effect/Semaphore'

import type { DbWorkerClient } from '@/platform/electron/workers/client.js'

/**
 * The main isolate's handle on the db-worker (the ledger's owner, ADR 0023). The layer is inert: the worker is spawned
 * by `start`, once the composition root is ready for it, so a second instance that quits at once never spawns a second
 * ledger owner. The worker is shut down once, by `shutdown` in the quit sequence or by the layer's finalizer.
 */
export class LedgerWorker extends Context.Service<
  LedgerWorker,
  {
    /** Spawns the worker on the first call; every later call returns the same client. */
    readonly start: Effect.Effect<DbWorkerClient>
    /** The client once started. */
    readonly current: Effect.Effect<Option.Option<DbWorkerClient>>
    /** For callbacks that run outside Effect (tray menu actions). */
    readonly currentUnsafe: () => DbWorkerClient | undefined
    /** Graceful close; a no-op before `start` and after the first call. */
    readonly shutdown: Effect.Effect<void>
  }
>()('watchtower/main/LedgerWorker') {
  static readonly layer = <R>(spawn: Effect.Effect<DbWorkerClient, never, R>): Layer.Layer<LedgerWorker, never, R> =>
    Layer.effect(
      LedgerWorker,
      Effect.gen(function* () {
        const context = yield* Effect.context<R>()
        const client = yield* Ref.make(Option.none<DbWorkerClient>())
        const lock = yield* Semaphore.make(1)
        const start = lock.withPermit(
          Effect.gen(function* () {
            const started = yield* Ref.get(client)
            if (Option.isSome(started)) return started.value
            const spawned = yield* Effect.provide(spawn, context)
            yield* Ref.set(client, Option.some(spawned))
            return spawned
          }),
        )
        const shutdown = yield* Effect.cached(
          lock.withPermit(
            Effect.flatMap(Ref.get(client), started =>
              Option.isSome(started) ? started.value.shutdownEffect() : Effect.void,
            ),
          ),
        )
        yield* Effect.addFinalizer(() => shutdown)
        return LedgerWorker.of({
          start,
          current: Ref.get(client),
          currentUnsafe: () => Option.getOrUndefined(Ref.getUnsafe(client)),
          shutdown,
        })
      }),
    )
}
