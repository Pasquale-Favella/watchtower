import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Ref from 'effect/Ref'

import type { MaintenanceHost } from './host.js'
import { parseBrewInfo, parseBunOutdated, parseOutdatedJson, parseYarnInfo } from './latest-parsers.js'
import { probeMaintenanceCommand } from './launcher.js'
import type { LatestLookup } from './ownership.js'
import { parseVersion } from './versions.js'

export const LATEST_FOUND_TTL = Duration.hours(1)
export const LATEST_MISSING_TTL = Duration.minutes(1)

/** The cache key for one lookup: the manager, its location and the package. */
export function latestCacheKey(lookup: LatestLookup): string | null {
  switch (lookup._tag) {
    case 'npm':
      return ['npm', lookup.prefix, lookup.packageName].join('\0')
    case 'pnpm':
    case 'bun':
    case 'yarn':
      return [lookup._tag, lookup.packageName].join('\0')
    case 'brew':
      return ['brew', lookup.brew, lookup.kind, lookup.name].join('\0')
    case 'none':
      return null
  }
}

/**
 * Asks the user's own package manager for the latest version (no HTTP from the app, ADR 0048 §4).
 * `currentVersion` answers when the manager reports nothing newer.
 */
export const lookupLatestVersion = Effect.fn('lookupLatestVersion')(function* (
  lookup: LatestLookup,
  currentVersion: string | null,
  host: MaintenanceHost,
) {
  const fromOutdated = (answer: ReturnType<typeof parseOutdatedJson>, exitCode: number) => {
    if (answer._tag === 'newer' && (exitCode === 0 || exitCode === 1)) return parseVersion(answer.version)
    return answer._tag === 'current' && exitCode === 0 ? currentVersion : null
  }
  switch (lookup._tag) {
    case 'npm': {
      // npm outdated exits 1 when something is outdated.
      const result = yield* probeMaintenanceCommand(host, 'npm', [
        'outdated',
        '-g',
        '--prefix',
        lookup.prefix,
        '--json',
        lookup.packageName,
      ])
      return result && fromOutdated(parseOutdatedJson(result.stdout, lookup.packageName), result.exitCode)
    }
    case 'pnpm': {
      const result = yield* probeMaintenanceCommand(host, 'pnpm', [
        'outdated',
        '-g',
        '--reporter=silent',
        '--format',
        'json',
        lookup.packageName,
      ])
      return result && fromOutdated(parseOutdatedJson(result.stdout, lookup.packageName), result.exitCode)
    }
    case 'bun': {
      // Colour splits versions with escape codes.
      const result = yield* probeMaintenanceCommand(host, 'bun', ['outdated', '-g', lookup.packageName], {
        env: { FORCE_COLOR: '0' },
      })
      return result?.exitCode === 0 ? fromOutdated(parseBunOutdated(result.stdout, lookup.packageName), 0) : null
    }
    case 'yarn': {
      // Yarn Classic's global list only reports installed versions. `info` reads its registry metadata.
      const result = yield* probeMaintenanceCommand(host, 'yarn', ['info', lookup.packageName, 'version', '--json'])
      return result?.exitCode === 0 ? parseYarnInfo(result.stdout) : null
    }
    case 'brew': {
      const args = ['info', '--json=v2', ...(lookup.kind === 'cask' ? ['--cask'] : []), lookup.name]
      const result = yield* probeMaintenanceCommand(host, lookup.brew, args)
      const version = result?.exitCode === 0 ? parseBrewInfo(result.stdout, lookup.kind) : null
      return version && parseVersion(version)
    }
    case 'none':
      return null
  }
})

interface CacheEntry {
  readonly version: string | null
  readonly expiresAt: number
}

export interface LatestVersionCache {
  /** Cached answer, or runs `lookup` (always when `fresh`). Found answers live 1 h, missing ones 1 min. */
  readonly get: <E, R>(
    key: string,
    lookup: Effect.Effect<string | null, E, R>,
    options?: { readonly fresh?: boolean },
  ) => Effect.Effect<string | null, E, R>
  readonly invalidate: (key?: string) => Effect.Effect<void>
}

export const makeLatestVersionCache = Effect.gen(function* () {
  const state = yield* Ref.make({ revision: 0, entries: new Map<string, CacheEntry>() })
  const get: LatestVersionCache['get'] = (key, lookup, options) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const { revision, entries } = yield* Ref.get(state)
      const cached = entries.get(key)
      if (!options?.fresh && cached && cached.expiresAt > now) return cached.version
      const version = yield* lookup
      const ttl = version === null ? LATEST_MISSING_TTL : LATEST_FOUND_TTL
      const storedAt = yield* Clock.currentTimeMillis
      yield* Ref.update(state, current => {
        if (current.revision !== revision) return current
        const entry = { version, expiresAt: storedAt + Duration.toMillis(ttl) }
        return { revision, entries: new Map(current.entries).set(key, entry) }
      })
      return version
    })
  const invalidate = (key?: string) =>
    Ref.update(state, ({ entries, revision }) => {
      const next = key === undefined ? new Map<string, CacheEntry>() : new Map(entries)
      if (key !== undefined) next.delete(key)
      return { revision: revision + 1, entries: next }
    })
  return { get, invalidate } satisfies LatestVersionCache
})
