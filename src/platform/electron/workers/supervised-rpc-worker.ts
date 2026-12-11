import type { Worker } from 'node:worker_threads'

import * as NodeWorkerPlatform from '@effect/platform-node/NodeWorker'
import * as Clock from 'effect/Clock'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as PubSub from 'effect/PubSub'
import { RpcClient, RpcWorker } from 'effect/rpc'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Scope from 'effect/Scope'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import * as SynchronizedRef from 'effect/SynchronizedRef'

/**
 * Crash-respawn backoff (Wave 7 §4.4 scheduling hygiene).
 *
 * Rationale:
 * - Base 1s: the first post-ready crash respawns fast (~0.8–1.2s jittered) —
 *   a lone crash is usually a flake, and downtime dominates any backoff gain.
 * - ×2 exponential: repeated rapid crashes are a poisoned worker until
 *   proven otherwise; growth buys the host and ledger room without a manual cap.
 * - Cap 30s (`Schedule.min` with `spaced(30s)`, then `jittered` — the
 *   production retry shape from Effect's Schedule docs): the worst case lands
 *   ~24–36s, i.e. tens of seconds, never minutes of dead UI.
 * - Reset 60s: a respawned worker that stays up longer than this has served
 *   at least two fastest cadence ticks (30s preset) — sustained health, so
 *   the streak clears and the next crash counts as attempt 1 again.
 */
export const RESPAWN_BACKOFF_BASE_MS = 1_000
export const RESPAWN_BACKOFF_CAP_MS = 30_000
export const RESPAWN_BACKOFF_RESET_AFTER_MS = 60_000

/** Capped exponential respawn backoff with jitter: attempt N (1-based) waits
 * `min(base * 2^(N-1), cap)`, scaled by `jittered` (±20%, mean-preserving) so
 * fleet/host timers don't thunder. `Schedule.min` is the v4 cap combinator. */
export const respawnBackoffSchedule = Schedule.min([
  Schedule.exponential(Duration.millis(RESPAWN_BACKOFF_BASE_MS)),
  Schedule.spaced(Duration.millis(RESPAWN_BACKOFF_CAP_MS)),
]).pipe(Schedule.jittered)

/** Pure streak rule: a crash landing more than `RESET_AFTER` past the
 * previous one closes the incident — the worker proved sustained health, so
 * the streak restarts at 1; otherwise it increments. Pure (wall ms in, count
 * out) so tests pin the rule without timers. */
export function nextRespawnAttempt(streak: number, nowMs: number, lastCrashMs: number | null): number {
  if (lastCrashMs === null || nowMs - lastCrashMs > RESPAWN_BACKOFF_RESET_AFTER_MS) return 1
  return streak + 1
}

/** The attempt-N backoff delay: steps the capped+jittered exponential N times
 * (`now` fixed — `exponential`/`jittered` are attempt-driven, not wall-clock,
 * so the Nth step IS the attempt-N delay). Exposed so tests assert growth,
 * jitter bounds, and the cap without sleeping. */
export const respawnBackoffDelayForAttempt = (attempt: number): Effect.Effect<Duration.Duration> =>
  Effect.gen(function* () {
    const step = yield* Schedule.toStep(respawnBackoffSchedule)
    const steps: number = Math.max(1, Math.floor(attempt))
    let delay: Duration.Duration = Duration.millis(0)
    for (let i = 0; i < steps; i++) {
      // `orDie`: the capped exponential never completes, so the step's `Done`
      // channel is unreachable — a completion would be a bug, fail loud.
      delay = (yield* Effect.orDie(step(0, undefined)))[1]
    }
    return delay
  })

/**
 * The official worker RPC protocol over one supervisor-owned native Worker.
 * The platform layer receives exactly that Worker once: a second spawn request
 * means two protocol scopes claimed one thread, which is a bug.
 */
export const workerRpcProtocolLayer = (
  worker: Worker,
  options: { readonly concurrency: number; readonly owner: string },
) => {
  let supplied = false
  return RpcClient.layerProtocolWorker({ size: 1, concurrency: options.concurrency }).pipe(
    Layer.provide(
      Layer.merge(
        NodeWorkerPlatform.layer(() => {
          if (supplied) throw new Error(`one protocol scope owns the supplied ${options.owner}`)
          supplied = true
          return worker
        }),
        RpcWorker.layerInitialMessage(Schema.Void, Effect.succeed(undefined)),
      ),
    ),
  )
}

/** One live incarnation of a worker, acquired by `spawn` inside its own scope. */
export interface SupervisedGeneration<Client> {
  readonly client: Client
  /** Completes once this generation can no longer serve requests (exit, error, protocol failure). */
  readonly failed: Effect.Effect<void>
  /** Bounded native cleanup, run with the time left of the drain deadline
   * before the generation scope closes. A defect here is reported by the
   * supervisor's finalizer. */
  readonly close?: (remaining: Duration.Duration) => Effect.Effect<void>
}

export type SupervisedRpcWorkerState = 'starting' | 'ready' | 'respawning' | 'unavailable' | 'stopping' | 'stopped'

export interface SupervisedRpcWorkerStatus {
  readonly state: SupervisedRpcWorkerState
  /** 1-based number of the generation that is (or was last) live; 0 before the first is ready. */
  readonly generation: number
}

/** Why the supervisor refused a call without running it. */
export type SupervisedRpcWorkerRefusal = 'unavailable' | 'overloaded'

export interface SupervisedRpcWorkerOptions<Client, Event, E, U> {
  /** Acquire one generation; succeeds once it is ready to serve. Runs inside the generation scope. */
  readonly spawn: (
    emit: (event: Event) => Effect.Effect<void>,
  ) => Effect.Effect<SupervisedGeneration<Client>, E, Scope.Scope>
  /** Concurrently admitted calls. */
  readonly capacity: number
  /** `wait` queues calls beyond capacity; `fail` refuses them as overloaded. */
  readonly overflow?: 'wait' | 'fail'
  /** Recreate a generation that failed after it was ready. A replacement that never becomes ready is not retried. */
  readonly respawn?: boolean
  /** The attempt-N respawn delay; defaults to the capped, jittered exponential. */
  readonly respawnDelay?: (attempt: number) => Effect.Effect<Duration.Duration>
  /** Bounds the whole shutdown: draining admitted calls, the graceful request and native cleanup. */
  readonly drainTimeout: Duration.Input
  /** Graceful close request sent to a healthy generation after the drain. */
  readonly shutdown?: (client: Client) => Effect.Effect<unknown, unknown>
  /** The caller-facing error for a refused call. */
  readonly refused: (reason: SupervisedRpcWorkerRefusal) => U
  /** Runs after a respawned generation is ready. */
  readonly onReplaced?: Effect.Effect<void>
}

export interface SupervisedRpcWorker<Client, Event, U> {
  /** Run one call on the current generation under admission. A call loses to
   * its generation's failure: it fails as `unavailable` and is never replayed.
   * Between a crash and the replacement's readiness calls are refused as
   * `unavailable`, never parked. */
  readonly use: <A, E, R>(call: (client: Client) => Effect.Effect<A, E, R>) => Effect.Effect<A, E | U, R>
  /** Events of every generation, in order; events of a retired generation are dropped. */
  readonly events: Stream.Stream<Event>
  readonly status: SubscriptionRef.SubscriptionRef<SupervisedRpcWorkerStatus>
}

interface Live<Client> {
  readonly number: number
  readonly generation: SupervisedGeneration<Client>
  readonly scope: Scope.Closeable
  readonly failed: Deferred.Deferred<undefined>
}

/**
 * Supervision shared by the main-process worker clients: one current
 * generation, admission, crash respawn with backoff, an ordered event stream,
 * an observable status, and a scoped finalizer that drains admitted calls,
 * asks the worker to close and then releases the generation, all under one
 * deadline.
 */
export const make = <Client, Event, E, U>(
  options: SupervisedRpcWorkerOptions<Client, Event, E, U>,
): Effect.Effect<SupervisedRpcWorker<Client, Event, U>, E, Scope.Scope> =>
  Effect.gen(function* () {
    const lifetime = yield* Effect.scope
    const status = yield* SubscriptionRef.make<SupervisedRpcWorkerStatus>({ state: 'starting', generation: 0 })
    const current = yield* SynchronizedRef.make<Option.Option<Live<Client>>>(Option.none())
    const admission = yield* Semaphore.make(options.capacity)
    const events = yield* PubSub.unbounded<Event>()
    const respawnDelay = options.respawnDelay ?? respawnBackoffDelayForAttempt
    let stopping = false
    let latest = 0

    const setState = (state: SupervisedRpcWorkerState, generation?: number) =>
      SubscriptionRef.update(status, previous => ({ state, generation: generation ?? previous.generation }))

    const spawnGeneration = Effect.gen(function* () {
      const number = latest + 1
      latest = number
      const scope = yield* Scope.fork(lifetime)
      const emit = (event: Event): Effect.Effect<void> =>
        Effect.suspend(() => (latest === number && !stopping ? PubSub.publish(events, event) : Effect.void))
      const acquired = yield* Effect.exit(options.spawn(emit).pipe(Scope.provide(scope)))
      if (Exit.isFailure(acquired)) {
        const closed = yield* Effect.exit(Scope.close(scope, acquired))
        // Unconfirmed cleanup outranks the acquisition failure that caused it.
        return yield* Exit.isFailure(closed) ? Effect.failCause(closed.cause) : Effect.failCause(acquired.cause)
      }
      const failed = yield* Deferred.make<undefined>()
      yield* Effect.forkIn(Effect.andThen(acquired.value.failed, Deferred.succeed(failed, undefined)), scope)
      return { number, generation: acquired.value, scope, failed } satisfies Live<Client>
    })

    const refuse = (reason: SupervisedRpcWorkerRefusal) => Effect.fail(options.refused(reason))

    const use = <A, CE, R>(call: (client: Client) => Effect.Effect<A, CE, R>): Effect.Effect<A, CE | U, R> => {
      const run: Effect.Effect<A, CE | U, R> = Effect.gen(function* () {
        const live = yield* SynchronizedRef.get(current)
        if (stopping || Option.isNone(live) || Deferred.isDoneUnsafe(live.value.failed))
          return yield* refuse('unavailable')
        return yield* Effect.raceFirst(
          call(live.value.generation.client),
          Effect.andThen(Deferred.await(live.value.failed), refuse('unavailable')),
        )
      })
      return Effect.suspend(() => {
        if (stopping) return refuse('unavailable')
        if (options.overflow === 'fail')
          return Semaphore.withPermitsIfAvailable(
            admission,
            1,
          )(run).pipe(
            Effect.flatMap(result => (Option.isSome(result) ? Effect.succeed(result.value) : refuse('overloaded'))),
          )
        return admission.withPermit(run)
      })
    }

    const first = yield* spawnGeneration
    yield* SynchronizedRef.set(current, Option.some(first))
    yield* setState('ready', first.number)

    const monitor = Effect.gen(function* () {
      let streak = 0
      let lastCrashAt: number | null = null
      while (true) {
        const live = yield* SynchronizedRef.get(current)
        if (Option.isNone(live)) return
        yield* Deferred.await(live.value.failed)
        if (stopping) return
        if (!options.respawn) {
          yield* setState('unavailable')
          return
        }
        yield* setState('respawning')
        yield* SynchronizedRef.set(current, Option.none())
        yield* Effect.exit(Scope.close(live.value.scope, Exit.void))
        const now = yield* Clock.currentTimeMillis
        const attempt = nextRespawnAttempt(streak, now, lastCrashAt)
        streak = attempt
        lastCrashAt = now
        const delay = yield* respawnDelay(attempt)
        yield* Effect.logError('worker.error').pipe(
          Effect.annotateLogs({
            event: 'worker.error',
            context: 'worker',
            op: 'worker-restart',
            label: `attempt ${attempt} backoff ${Math.round(Duration.toMillis(delay))}ms`,
            count: attempt,
          }),
        )
        yield* Effect.sleep(delay)
        const replacement = yield* Effect.exit(spawnGeneration)
        if (Exit.isFailure(replacement)) {
          yield* setState('unavailable')
          return
        }
        yield* SynchronizedRef.set(current, Option.some(replacement.value))
        yield* setState('ready', replacement.value.number)
        if (options.onReplaced) yield* options.onReplaced
      }
    })
    const monitorFiber = yield* Effect.forkIn(monitor, lifetime)

    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        stopping = true
        yield* setState('stopping')
        yield* Fiber.interrupt(monitorFiber)
        const startedAt = yield* Clock.currentTimeMillis
        const budget = Duration.toMillis(Duration.fromInputUnsafe(options.drainTimeout))
        const remaining = Effect.map(Clock.currentTimeMillis, now =>
          Duration.millis(Math.max(0, startedAt + budget - now)),
        )
        yield* admission
          .withPermits(options.capacity)(Effect.void)
          .pipe(Effect.timeoutOption(yield* remaining))
        const live = yield* SynchronizedRef.getAndSet(current, Option.none())
        let cleanup: Exit.Exit<void> = Exit.void
        if (Option.isSome(live)) {
          const { generation, failed, scope } = live.value
          const left = yield* remaining
          if (options.shutdown && !Deferred.isDoneUnsafe(failed) && Duration.toMillis(left) > 0) {
            yield* Effect.raceFirst(options.shutdown(generation.client), Deferred.await(failed)).pipe(
              Effect.timeoutOption(left),
              Effect.ignore,
            )
          }
          // Calls still running past the drain fail now; none is replayed.
          yield* Deferred.succeed(failed, undefined)
          if (generation.close) cleanup = yield* Effect.exit(generation.close(yield* remaining))
          const closed = yield* Effect.exit(Scope.close(scope, Exit.void))
          if (Exit.isSuccess(cleanup)) cleanup = closed
        }
        yield* setState('stopped')
        yield* PubSub.shutdown(events)
        if (Exit.isFailure(cleanup)) return yield* Effect.failCause(cleanup.cause)
      }),
    )

    return { use, events: Stream.fromPubSub(events), status } satisfies SupervisedRpcWorker<Client, Event, U>
  })

/** Service-factory namespace: `SupervisedRpcWorker.make(options)`. */
export const SupervisedRpcWorker = { make } as const
