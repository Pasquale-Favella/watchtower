import * as Effect from 'effect/Effect'
import * as Semaphore from 'effect/Semaphore'

/** Mutual exclusion per key. A key's lock is dropped when its last holder or waiter leaves, so settled keys do not pile up. */
export interface KeyedMutex<K> {
  readonly withLock: <A, E, R>(key: K, effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  /** How many keys currently have a holder or a waiter. */
  readonly size: () => number
}

export function makeKeyedMutex<K>(): KeyedMutex<K> {
  const entries = new Map<K, { readonly semaphore: Semaphore.Semaphore; users: number }>()
  const withLock = <A, E, R>(key: K, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.uninterruptibleMask(restore =>
      Effect.suspend(() => {
        let entry = entries.get(key)
        if (!entry) {
          entry = { semaphore: Semaphore.makeUnsafe(1), users: 0 }
          entries.set(key, entry)
        }
        const held = entry
        held.users += 1
        return restore(held.semaphore.withPermit(effect)).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              held.users -= 1
              if (held.users === 0) entries.delete(key)
            }),
          ),
        )
      }),
    )
  return { withLock, size: () => entries.size }
}
