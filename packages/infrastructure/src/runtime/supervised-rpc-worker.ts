import type { Worker } from 'node:worker_threads'

import * as NodeWorkerPlatform from '@effect/platform-node/NodeWorker'
import type * as Cause from 'effect/Cause'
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
export const respawnBackoffDelayForAttempt: (attempt: number) => Effect.Effect<Duration.Duration> = Effect.fn(
  'SupervisedRpcWorker.respawnBackoffDelayForAttempt',
)(function* (attempt: number) {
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

export type SupervisedRpcWorkerState =
  'starting' | 'ready' | 'respawning' | 'replacing' | 'unavailable' | 'stopping' | 'stopped'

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
  /** Calls admitted between a crash and the respawned generation's readiness:
   * `refuse` (default) fails them as `unavailable`; `queue` parks them, under
   * admission, until the replacement serves them. Queued calls fail as
   * `unavailable` when the respawn gives up or the supervisor shuts down.
   * Calls in flight on the crashed generation still fail; none is replayed. */
  readonly whileRespawning?: 'queue' | 'refuse'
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

/** A forced replacement of one live generation (see `SupervisedRpcWorker.replace`). */
export interface SupervisedRpcWorkerReplacement<Client, X, Y> {
  /** The generation to replace. When it is no longer live the call does nothing. */
  readonly target: Client
  /** Ends the target's native resources (for example a confirmed thread
   * termination). It runs before the target's in-flight calls fail and before
   * its scope closes. A failure fails closed: the target's scope stays open,
   * no replacement is spawned and the supervisor becomes `unavailable`. */
  readonly retire: (client: Client) => Effect.Effect<void, X>
  /** Read once the target is retired: `false` skips the replacement and leaves
   * the supervisor `unavailable` (for example because shutdown began). */
  readonly proceed?: Effect.Effect<boolean>
  /** Bounds the replacement's readiness, on the caller's Clock. */
  readonly deadline: Duration.Input
  /** The failure of a replacement that missed the deadline. */
  readonly timedOut: () => X
  /** Runs once the replacement is ready and before it serves; a failure closes
   * it and leaves the supervisor `unavailable`. */
  readonly onReady?: Effect.Effect<void, Y>
}

export interface SupervisedRpcWorkerUseOptions {
  /** Overrides the supervisor's `whileRespawning` for this call. */
  readonly whileRespawning?: 'queue' | 'refuse'
}

export interface SupervisedRpcWorker<Client, Event, U, E = never> {
  /** Run one call on the current generation under admission. A call loses to
   * its generation's failure: it fails as `unavailable` and is never replayed.
   * Between a crash and the replacement's readiness calls follow
   * `whileRespawning` (overridable per call). During a forced `replace` calls
   * wait for its outcome. */
  readonly use: <A, E, R>(
    call: (client: Client) => Effect.Effect<A, E, R>,
    options?: SupervisedRpcWorkerUseOptions,
  ) => Effect.Effect<A, E | U, R>
  /** Force-replace a live generation while calls that arrive meanwhile wait
   * for the outcome (fail closed: a failed retirement, a replacement that
   * misses its deadline or a failed `onReady` leaves the supervisor
   * `unavailable`). Runs uninterruptibly on the caller's fiber. A call while a
   * replacement is in progress joins it and receives its outcome. The
   * supervisor's `onReplaced` runs once the replacement serves. */
  readonly replace: <X, Y = never>(
    replacement: SupervisedRpcWorkerReplacement<Client, X, Y>,
  ) => Effect.Effect<void, X | Y | E | U>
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
export const make: <Client, Event, E, U>(
  options: SupervisedRpcWorkerOptions<Client, Event, E, U>,
) => Effect.Effect<SupervisedRpcWorker<Client, Event, U, E>, E, Scope.Scope> = Effect.fn('SupervisedRpcWorker.make')(
  function* <Client, Event, E, U>(options: SupervisedRpcWorkerOptions<Client, Event, E, U>) {
    const lifetime = yield* Effect.scope
    // Every generation's scope lives under this one, registered before the supervisor's finalizer: a respawned
    // generation is still open when that finalizer drains it and asks it to close.
    const generations = yield* Scope.fork(lifetime)
    const status = yield* SubscriptionRef.make<SupervisedRpcWorkerStatus>({ state: 'starting', generation: 0 })
    const current = yield* SynchronizedRef.make<Option.Option<Live<Client>>>(Option.none())
    const admission = yield* Semaphore.make(options.capacity)
    const events = yield* PubSub.unbounded<Event>()
    const respawnDelay = options.respawnDelay ?? respawnBackoffDelayForAttempt
    let stopping = false
    let latest = 0
    /** The forced replacement in progress; calls and the monitor wait for it. */
    let replacing: { readonly outcome: Effect.Effect<void, unknown> } | undefined
    /** Open from a crash until the respawn settles; queued calls wait on it. */
    let respawning: Deferred.Deferred<undefined> | undefined
    const settleRespawn = Effect.suspend(() => {
      const gate = respawning
      respawning = undefined
      return gate ? Deferred.succeed(gate, undefined) : Effect.void
    })

    const setState = (state: SupervisedRpcWorkerState, generation?: number) =>
      SubscriptionRef.update(status, previous => ({ state, generation: generation ?? previous.generation }))

    /** Acquire one generation in its own scope; a failed or late acquisition closes that scope. */
    const spawnGeneration = <X = never>(deadline?: { readonly duration: Duration.Input; readonly timedOut: () => X }) =>
      Effect.gen(function* () {
        const number = latest + 1
        latest = number
        const scope = yield* Scope.fork(generations)
        const emit = (event: Event): Effect.Effect<void> =>
          Effect.suspend(() => (latest === number && !stopping ? PubSub.publish(events, event) : Effect.void))
        const acquire = options.spawn(emit).pipe(Scope.provide(scope))
        const bounded: Effect.Effect<SupervisedGeneration<Client>, E | X> = deadline
          ? Effect.timeoutOrElse(acquire, {
              duration: deadline.duration,
              orElse: () => Effect.fail(deadline.timedOut()),
            })
          : acquire
        const acquired = yield* Effect.exit(bounded)
        if (Exit.isFailure(acquired)) {
          const closed = yield* Effect.exit(Scope.close(scope, acquired))
          // Unconfirmed cleanup outranks the acquisition failure that caused it.
          return yield* Exit.isFailure(closed) ? Effect.failCause(closed.cause) : Effect.failCause(acquired.cause)
        }
        const failed = yield* Deferred.make<undefined>()
        const live: Live<Client> = { number, generation: acquired.value, scope, failed }
        // The respawn gate opens before the crash is observable, so no call
        // admitted after it is refused in the gap before the monitor wakes.
        const openRespawn = Effect.sync(() => {
          const isCurrent = Option.getOrUndefined(SynchronizedRef.getUnsafe(current)) === live
          if (options.respawn && !stopping && !replacing && !respawning && isCurrent)
            respawning = Deferred.makeUnsafe<undefined>()
        })
        yield* Effect.forkIn(
          acquired.value.failed.pipe(Effect.andThen(openRespawn), Effect.andThen(Deferred.succeed(failed, undefined))),
          scope,
        )
        return live
      })

    const refuse = (reason: SupervisedRpcWorkerRefusal) => Effect.fail(options.refused(reason))

    /** Wait out a forced replacement in progress, whatever its outcome. */
    const awaitReplacement = Effect.suspend(() => (replacing ? Effect.exit(replacing.outcome) : Effect.void))

    const use = <A, CE, R>(
      call: (client: Client) => Effect.Effect<A, CE, R>,
      useOptions?: SupervisedRpcWorkerUseOptions,
    ): Effect.Effect<A, CE | U, R> => {
      const queue = (useOptions?.whileRespawning ?? options.whileRespawning) === 'queue'
      const run: Effect.Effect<A, CE | U, R> = Effect.gen(function* () {
        while (replacing || (queue && respawning && !stopping)) {
          if (replacing) yield* awaitReplacement
          else if (respawning) yield* Deferred.await(respawning)
        }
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

    const replace = <X, Y = never>(
      replacement: SupervisedRpcWorkerReplacement<Client, X, Y>,
    ): Effect.Effect<void, X | Y | E | U> =>
      Effect.suspend(() => {
        // A joiner receives the outcome of the replacement it joined.
        if (replacing) return replacing.outcome as Effect.Effect<void, X | Y | E | U>
        if (stopping) return refuse('unavailable')
        const target = Option.getOrUndefined(SynchronizedRef.getUnsafe(current))
        if (!target || target.generation.client !== replacement.target || Deferred.isDoneUnsafe(target.failed))
          return Effect.void
        const outcome = Deferred.makeUnsafe<undefined, X | Y | E | U>()
        replacing = { outcome: Deferred.await(outcome) }
        const failClosed = <A>(cause: Cause.Cause<A>) =>
          Effect.andThen(setState('unavailable'), Effect.failCause(cause))
        const body = Effect.gen(function* () {
          yield* setState('replacing')
          const retired = yield* Effect.exit(replacement.retire(target.generation.client))
          yield* SynchronizedRef.set(current, Option.none())
          // The target's in-flight calls fail now; none is replayed.
          yield* Deferred.succeed(target.failed, undefined)
          if (Exit.isFailure(retired)) return yield* failClosed(retired.cause)
          yield* Effect.exit(Scope.close(target.scope, Exit.void))
          const proceed = replacement.proceed ? yield* replacement.proceed : true
          if (stopping || !proceed) return yield* setState('unavailable')
          const spawned = yield* Effect.exit(
            spawnGeneration({ duration: replacement.deadline, timedOut: replacement.timedOut }),
          )
          if (Exit.isFailure(spawned)) return yield* failClosed(spawned.cause)
          if (replacement.onReady) {
            const ready = yield* Effect.exit(replacement.onReady)
            if (Exit.isFailure(ready)) {
              yield* Effect.exit(Scope.close(spawned.value.scope, Exit.void))
              return yield* failClosed(ready.cause)
            }
          }
          yield* SynchronizedRef.set(current, Option.some(spawned.value))
          yield* setState('ready', spawned.value.number)
          if (options.onReplaced) yield* options.onReplaced
        })
        return Effect.uninterruptible(
          body.pipe(
            Effect.onExit(exit =>
              Effect.suspend(() => {
                replacing = undefined
                return Deferred.done(
                  outcome,
                  Exit.isSuccess(exit) ? Exit.succeed(undefined) : Exit.failCause(exit.cause),
                )
              }),
            ),
          ),
        )
      })

    const first = yield* spawnGeneration()
    yield* SynchronizedRef.set(current, Option.some(first))
    yield* setState('ready', first.number)

    const monitor = Effect.gen(function* () {
      let streak = 0
      let lastCrashAt: number | null = null
      while (true) {
        yield* awaitReplacement
        const live = yield* SynchronizedRef.get(current)
        if (Option.isNone(live)) return
        yield* Deferred.await(live.value.failed)
        if (stopping) return
        // A forced replacement retired this generation: follow its outcome.
        if (replacing || Option.getOrUndefined(SynchronizedRef.getUnsafe(current)) !== live.value) continue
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
        const replacement = yield* Effect.exit(spawnGeneration())
        if (Exit.isFailure(replacement)) {
          yield* setState('unavailable')
          yield* settleRespawn
          return
        }
        yield* SynchronizedRef.set(current, Option.some(replacement.value))
        yield* setState('ready', replacement.value.number)
        yield* settleRespawn
        if (options.onReplaced) yield* options.onReplaced
      }
    })
    const monitorFiber = yield* Effect.forkIn(monitor, lifetime)

    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        stopping = true
        yield* setState('stopping')
        // Calls queued behind a respawn fail as `unavailable` now.
        yield* settleRespawn
        // A forced replacement settles first: it never leaves a generation behind this finalizer.
        yield* awaitReplacement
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

    return {
      use,
      replace,
      events: Stream.fromPubSub(events),
      status,
    } satisfies SupervisedRpcWorker<Client, Event, U, E>
  },
)

/** Service-factory namespace: `SupervisedRpcWorker.make(options)`. */
export const SupervisedRpcWorker = { make } as const
