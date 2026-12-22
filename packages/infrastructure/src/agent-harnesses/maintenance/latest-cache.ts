import * as Clock from 'effect/Clock'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'

export const LATEST_FOUND_TTL = Duration.hours(1)
export const LATEST_MISSING_TTL = Duration.minutes(1)

interface CacheEntry {
  readonly version: string | null
  readonly expiresAt: number
  /** Set while the lookup runs; later callers wait for the same answer. */
  readonly running?: Deferred.Deferred<string | null>
}

export interface LatestVersionCache {
  /** Cached answer, or runs `lookup` (always when `fresh`, unless one is already running). Found answers live 1 h,
   *  missing ones 1 min. A missing answer falls back to the last version seen, so a known update does not vanish. */
  readonly get: <R>(
    key: string,
    lookup: Effect.Effect<string | null, never, R>,
    options?: { readonly fresh?: boolean },
  ) => Effect.Effect<string | null, never, R>
  /** Forgets cached answers and detaches running lookups. The last version seen stays as the fallback. */
  readonly invalidate: Effect.Effect<void>
}

export const makeLatestVersionCache = Effect.gen(function* () {
  const scope = yield* Effect.scope
  const entries = new Map<string, CacheEntry>()
  const lastKnown = new Map<string, string>()
  const orLastKnown = (key: string, version: string | null) => version ?? lastKnown.get(key) ?? null

  const get: LatestVersionCache['get'] = (key, lookup, options) =>
    Effect.uninterruptibleMask(restore =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const cached = entries.get(key)
        if (cached?.running) return yield* restore(Deferred.await(cached.running))
        if (!options?.fresh && cached && cached.expiresAt > now) return orLastKnown(key, cached.version)

        const running = Deferred.makeUnsafe<string | null>()
        const claim: CacheEntry = { version: null, expiresAt: 0, running }
        entries.set(key, claim)
        const settle = (exit: Exit.Exit<string | null>) =>
          Effect.gen(function* () {
            const settledAt = yield* Clock.currentTimeMillis
            // An invalidated lookup answers its own callers but leaves nothing behind.
            if (entries.get(key) === claim) {
              entries.delete(key)
              if (Exit.isSuccess(exit)) {
                const version = exit.value
                const ttl = version === null ? LATEST_MISSING_TTL : LATEST_FOUND_TTL
                entries.set(key, { version, expiresAt: settledAt + Duration.toMillis(ttl) })
                if (version !== null) lastKnown.set(key, version)
              }
            }
            yield* Deferred.done(
              running,
              Exit.map(exit, version => orLastKnown(key, version)),
            )
          })
        // The lookup belongs to the cache: a caller that goes away must not cancel it for the others.
        yield* restore(lookup).pipe(Effect.onExit(settle), Effect.forkIn(scope))
        return yield* restore(Deferred.await(running))
      }),
    )
  return { get, invalidate: Effect.sync(() => entries.clear()) } satisfies LatestVersionCache
})
