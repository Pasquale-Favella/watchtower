import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'

import type { ProjectSummary } from '@/core/domain/observations/types.js'
import type { AppConfig } from '@/infrastructure/config/app-config.js'
import { acquireCacheRefreshLockEffect, type RefreshLockHandle } from '@/infrastructure/ingestion/cache-refresh-lock.js'
import type { SessionCache } from '@/infrastructure/ingestion/session-cache.js'

export type CacheRefreshParseOptions = {
  readonly readOnly?: boolean
  readonly refreshLock?: RefreshLockHandle
}

type CacheRefreshCoordinatorOptions = {
  readonly priorSnapshot: SessionCache
  readonly parse: (
    cache: SessionCache,
    options: CacheRefreshParseOptions,
  ) => Effect.Effect<ProjectSummary[], Error, AppConfig | FileSystem.FileSystem>
  readonly loadLatest: () => Effect.Effect<SessionCache, Error, AppConfig | FileSystem.FileSystem>
  readonly isRefreshFallbackError: (error: Error) => boolean
}

/** Own the warm-cache lock, authoritative reload, fallback parse, and release. */
export const coordinateCacheRefreshEffect = Effect.fnUntraced(function* (
  options: CacheRefreshCoordinatorOptions,
): Effect.fn.Return<ProjectSummary[], Error, AppConfig | FileSystem.FileSystem> {
  const { priorSnapshot, parse, loadLatest, isRefreshFallbackError } = options
  return yield* Effect.uninterruptibleMask(restore =>
    restore(acquireCacheRefreshLockEffect()).pipe(
      Effect.flatMap(owned =>
        restore(
          Effect.gen(function* () {
            if (owned.outcome === 'timed-out' || owned.outcome === 'unavailable') {
              return yield* parse(priorSnapshot, { readOnly: true })
            }
            if (owned.outcome === 'completed-by-other') {
              const latest = yield* loadLatest()
              return yield* parse(latest, { readOnly: true })
            }

            // Reload only after ownership is canonical. This closes the lost-update
            // window between the pre-gate read and the holder's completed publication.
            const latest = yield* loadLatest()
            return yield* parse(latest, { refreshLock: owned.handle }).pipe(
              Effect.catch(error => {
                if (!isRefreshFallbackError(error)) return Effect.fail(error)
                return Effect.gen(function* () {
                  const newest = yield* loadLatest()
                  return yield* parse(newest, { readOnly: true })
                })
              }),
            )
          }),
        ).pipe(Effect.onExit(() => (owned.outcome === 'acquired' ? owned.handle.releaseEffect : Effect.void))),
      ),
    ),
  )
})
