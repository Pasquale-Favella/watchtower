import type * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Scope from 'effect/Scope'
import * as Semaphore from 'effect/Semaphore'

/**
 * Coordinates background work per key: one fiber per key drains while there is work. A wake for a key that is already
 * draining is never lost and never starts a second fiber; it makes the running fiber drain once more after its current
 * pass. Many wakes during one pass fold into that one extra pass.
 */
export interface KeyedRunCoordinator<K> {
  /** Starts the key's drain, or asks the running drain for one more pass. Returns without waiting. */
  readonly wake: (key: K) => Effect.Effect<void>
  /** Wakes the key and waits until it is idle again, so the pass that serves this wake has ended. */
  readonly run: (key: K) => Effect.Effect<void>
  /** Interrupts the key's drain and drops its pending wake. A later wake starts afresh. */
  readonly interrupt: (key: K) => Effect.Effect<void>
  /** Waits until the key, or every key when none is given, has no drain running. */
  readonly awaitIdle: (key?: K) => Effect.Effect<void>
  readonly isActive: (key: K) => Effect.Effect<boolean>
}

export interface KeyedRunCoordinatorOptions<K, E, R> {
  /** One pass over the key's work. A failure ends that pass only; a wake that arrived meanwhile is still served. */
  readonly drain: (key: K) => Effect.Effect<void, E, R>
  /** Runs when a key goes from idle to draining, before its first pass. */
  readonly started?: ((key: K) => Effect.Effect<void, never, R>) | undefined
  /** Runs when the key goes idle, with the exit of its last pass (an interruption when it was interrupted). */
  readonly settled?: ((key: K, exit: Exit.Exit<void, E>) => Effect.Effect<void, never, R>) | undefined
  /** Bounds how many keys run a pass at once. Unbounded by default. */
  readonly concurrency?: number | undefined
}

interface Entry {
  /** Set by a wake that arrives while a pass runs; the loop clears it before each pass. */
  pending: boolean
  /** Completed once the entry is retired, whatever ended it. */
  readonly done: Deferred.Deferred<undefined>
  fiber?: Fiber.Fiber<void, never> | undefined
}

/**
 * Makes a coordinator whose drain fibers belong to the current Scope: closing it interrupts them, and a wake after that
 * does nothing. The drain runs with the services of the effect that made the coordinator.
 */
export const makeKeyedRunCoordinator = Effect.fnUntraced(function* <K, E, R>(
  options: KeyedRunCoordinatorOptions<K, E, R>,
): Effect.fn.Return<KeyedRunCoordinator<K>, never, Scope.Scope | R> {
  const scope = yield* Scope.Scope
  const context: Context.Context<R> = yield* Effect.context<R>()
  const permits = options.concurrency === undefined ? undefined : yield* Semaphore.make(options.concurrency)
  const entries = new Map<K, Entry>()

  const retire = (key: K, entry: Entry) => {
    if (entries.get(key) === entry) entries.delete(key)
  }

  const pass = (key: K) => (permits ? permits.withPermit(options.drain(key)) : options.drain(key))

  const passes = (key: K, entry: Entry): Effect.Effect<Exit.Exit<void, E>, never, R> =>
    Effect.gen(function* () {
      if (options.started) yield* options.started(key)
      while (true) {
        entry.pending = false
        const last = yield* Effect.exit(pass(key))
        // No yield between this check and the retirement, so a wake either set `pending` already or finds no entry
        // and starts a new drain.
        if (!entry.pending) {
          retire(key, entry)
          return last
        }
      }
    })

  const loop = (key: K, entry: Entry): Effect.Effect<void, never, R> =>
    Effect.uninterruptibleMask(restore =>
      Effect.gen(function* () {
        const ended = yield* Effect.exit(restore(passes(key, entry)))
        retire(key, entry)
        // The passes never fail, so a failed exit here is an interruption.
        const last: Exit.Exit<void, E> = Exit.isSuccess(ended) ? ended.value : Exit.failCause(ended.cause)
        if (options.settled) yield* options.settled(key, last)
      }),
    )

  const wake = (key: K): Effect.Effect<void> =>
    Effect.suspend(() => {
      const active = entries.get(key)
      if (active) {
        active.pending = true
        return Effect.void
      }
      if (scope.state._tag === 'Closed') return Effect.void
      const entry: Entry = { pending: false, done: Deferred.makeUnsafe<undefined>() }
      entries.set(key, entry)
      return Effect.forkIn(Effect.provideContext(loop(key, entry), context), scope).pipe(
        Effect.map(fiber => {
          entry.fiber = fiber
          // A fiber interrupted before it started never runs its own cleanup.
          fiber.addObserver(() => {
            retire(key, entry)
            Deferred.doneUnsafe(entry.done, Exit.succeed(undefined))
          })
        }),
      )
    })

  const run = (key: K): Effect.Effect<void> =>
    wake(key).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          const entry = entries.get(key)
          return entry ? Deferred.await(entry.done) : Effect.void
        }),
      ),
    )

  const interrupt = (key: K): Effect.Effect<void> =>
    Effect.suspend(() => {
      const entry = entries.get(key)
      if (!entry?.fiber) return Effect.void
      entry.pending = false
      return Fiber.interrupt(entry.fiber).pipe(Effect.andThen(Deferred.await(entry.done)))
    })

  const awaitIdle = (key?: K): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (key !== undefined) {
        const entry = entries.get(key)
        return entry ? Deferred.await(entry.done) : Effect.void
      }
      const first = entries.values().next()
      return first.done ? Effect.void : Deferred.await(first.value.done).pipe(Effect.andThen(awaitIdle()))
    })

  return {
    wake,
    run,
    interrupt,
    awaitIdle,
    isActive: key => Effect.sync(() => entries.has(key)),
  } satisfies KeyedRunCoordinator<K>
})
