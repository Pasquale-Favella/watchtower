import type * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Scope from 'effect/Scope'
import * as Semaphore from 'effect/Semaphore'

/** One fiber per key. Wakes during a pass are never lost and fold into one extra pass. */
export interface KeyedRunCoordinator<K> {
  readonly wake: (key: K) => Effect.Effect<void>
  /** Waits until the pass that serves this wake has ended. */
  readonly run: (key: K) => Effect.Effect<void>
  /** Also drops the key's pending wake. */
  readonly interrupt: (key: K) => Effect.Effect<void>
  /** Waits for every key when none is given. */
  readonly awaitIdle: (key?: K) => Effect.Effect<void>
  readonly isActive: (key: K) => Effect.Effect<boolean>
}

export interface KeyedRunCoordinatorOptions<K, E, R> {
  /** A failure ends that pass only; a wake that arrived meanwhile is still served. */
  readonly drain: (key: K) => Effect.Effect<void, E, R>
  /** Runs before the first pass of an idle key. */
  readonly started?: ((key: K) => Effect.Effect<void, never, R>) | undefined
  /** Gets the exit of the last pass. */
  readonly settled?: ((key: K, exit: Exit.Exit<void, E>) => Effect.Effect<void, never, R>) | undefined
  /** How many keys run a pass at once; unbounded by default. */
  readonly concurrency?: number | undefined
}

interface Entry {
  pending: boolean
  readonly done: Deferred.Deferred<undefined>
  fiber?: Fiber.Fiber<void, never> | undefined
}

/** Closing the Scope interrupts the drains; a wake after that does nothing. */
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
        // No yield between this check and the retirement, or a wake in between would be lost.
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
