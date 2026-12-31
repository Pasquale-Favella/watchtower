import type { CachedCall, CachedFile, FileFingerprint } from '@watchtower/shared/schemas/session-cache'
import {
  cachedFileSchema,
  providerSectionSchema,
  type SessionCache,
  sessionCacheSchema,
} from '@watchtower/shared/schemas/session-cache'
import { createHash } from 'crypto'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SchemaGetter from 'effect/SchemaGetter'
import * as Semaphore from 'effect/Semaphore'
import { readFileSync, unlinkSync } from 'fs'
import { stat as nativeStat } from 'fs/promises'
import { join } from 'path'

import { AppConfig } from '../config/app-config.js'
import { type AppPaths, resolveSnapshotEnvVar, type SnapshotEnvVar } from '../config/environment.js'
import { writeFileAtomic } from '../filesystem/atomic-write.js'

const decodeCachedFileResult = Schema.decodeUnknownResult(cachedFileSchema)

export type {
  CachedCall,
  CachedFile,
  CachedTurn,
  CachedUsage,
  FileFingerprint,
  ProviderSection,
  SessionCache,
} from '@watchtower/shared/schemas/session-cache'

// Bump to force a full re-parse. A bump must also add the previous version to `PRIOR_CACHE_VERSIONS`, or the
// history of deleted transcripts vanishes.
export const CACHE_VERSION = 7

// Versioned so that binaries with different schemas never overwrite each other's cache.
const CACHE_FILE = `session-cache.v${CACHE_VERSION}.json`
// Still owned by old binaries: never write or delete it, only copy from it.
const LEGACY_CACHE_FILE = 'session-cache.json'
const TEMP_FILE_MAX_AGE_MS = 5 * 60 * 1000

export const PROVIDER_ENV_VARS: Record<string, string[]> = {
  claude: ['CLAUDE_CONFIG_DIRS', 'CLAUDE_CONFIG_DIR'],
  codewhale: ['CODEWHALE_HOME'],
  codex: ['CODEX_HOME'],
  hermes: ['HERMES_HOME'],
  'lingtai-tui': ['LINGTAI_HOME', 'LINGTAI_TUI_HOME', 'LINGTAI_TUI_GLOBAL_DIR'],
  droid: ['FACTORY_DIR'],
  cursor: ['XDG_DATA_HOME'],
  'cursor-agent': ['XDG_DATA_HOME'],
  opencode: ['XDG_DATA_HOME', 'OPENCODE_DATA_DIR', 'OPENCODE_DB_PREFIX'],
  goose: ['GOOSE_PATH_ROOT', 'XDG_DATA_HOME'],
  crush: ['CRUSH_GLOBAL_DATA', 'LOCALAPPDATA', 'XDG_DATA_HOME'],
  warp: ['WARP_DB_PATH'],
  antigravity: ['WATCHTOWER_CACHE_DIR'],
  qwen: ['QWEN_DATA_DIR'],
  'ibm-bob': ['XDG_CONFIG_HOME'],
  quickdesk: ['QUICKWORK_HOME'],
  kimicode: ['KIMI_CODE_HOME'],
}

// Entries survive the deletion of their source files, so past totals never drop.
export const DURABLE_PROVIDER_NAMES: ReadonlySet<string> = new Set(['copilot'])

// Change a provider's value whenever its parser output changes: unchanged files are otherwise served from the cache
// without running the parser.
export const PROVIDER_PARSE_VERSIONS: Record<string, string> = {
  claude: 'advisor-usage-v1-skills-rich-capture-v1-cross-provider-pr-v1',
  cline: 'worktree-project-grouping-v1',
  codewhale: 'aggregate-session-v1-est-cost',
  // Bump CODEX_CACHE_VERSION together with this one, or that cache keeps serving the old parse.
  codex: 'mcp-attribution-v2-est-cost-rich-capture-v1-cross-provider-pr-v1',
  cursor: 'composer-anchored-crediting-v1-est-cost',
  'cursor-agent': 'workspaceless-transcript-v1',
  // The Copilot parser decides which source owns a session's tokens, so a cached turn would keep a superseded split
  // and double-count or under-report.
  copilot: 'cli-shutdown-cost-v1-skills-session-store-v1-leg-deltas-v1',
  grok: 'estimated-cost-v1',
  hermes: 'reasoning-output-accounting-v1-est-cost',
  'lingtai-tui': 'token-ledger-registry-activity-v3',
  'ibm-bob': 'worktree-project-grouping-v1',
  kiro: 'ide-parsing-v1-est-cost',
  quickdesk: 'emf-sqlite-v2-est-cost',
  kimicode: 'wire-usage-v1-est-cost',
  'kilo-code': 'worktree-project-grouping-v1',
  'roo-code': 'worktree-project-grouping-v1',
  warp: 'worktree-project-grouping-v1-est-cost',
  antigravity: 'worktree-project-grouping-v5',
}

function getCachePath(cacheDir: string): string {
  return join(cacheDir, CACHE_FILE)
}

function getLegacyCachePath(cacheDir: string): string {
  return join(cacheDir, LEGACY_CACHE_FILE)
}

export function sessionCachePath(cacheDir: string): string {
  return getCachePath(cacheDir)
}

/**
 * Hashes what each seam reads from `paths`, not `process.env`, so a changed record invalidates cached rows.
 * `WATCHTOWER_CACHE_DIR` and `CODEX_HOME` hash their resolved value.
 * The cast is safe because a test checks every name against the inventory.
 */
export function computeEnvFingerprint(provider: string, paths: AppPaths): string {
  const vars = PROVIDER_ENV_VARS[provider] ?? []
  const parts = vars.map(v => `${v}=${resolveSnapshotEnvVar(v as SnapshotEnvVar, paths) ?? ''}`)
  const parseVersion = PROVIDER_PARSE_VERSIONS[provider]
  if (parseVersion) parts.push(`parser=${parseVersion}`)
  return createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16)
}

export function emptyCache(): SessionCache {
  return { version: CACHE_VERSION, providers: {}, complete: false }
}

/** Only a finished full scan sets this: an interrupted cold start leaves entries but is still cold. */
export function isCacheComplete(cache: SessionCache): boolean {
  return cache.complete === true
}

/**
 * True once per provider for caches written before PR evidence covered every forge. The env fingerprint stays
 * unchanged so the ledger replaces each source instead of duplicating its rows.
 */
export function sectionNeedsPrEvidenceReparse(section: { prEvidenceV2?: boolean }): boolean {
  return section.prEvidenceV2 !== true
}

/**
 * Older caches wrote these optional flags unchecked, so malformed values are normalized instead of rejecting the
 * file.
 */
function normalizeOptionalFlag<
  S extends Schema.Constraint & { readonly Type: boolean | undefined; readonly Encoded: boolean | undefined },
>(field: Schema.mutableKey<S>, normalize: (value: unknown) => boolean) {
  return Schema.mutableKey(
    Schema.optional(Schema.Unknown).pipe(
      Schema.decodeTo(field.schema, {
        decode: SchemaGetter.transform((value: unknown | undefined) =>
          value === undefined ? undefined : normalize(value),
        ),
        encode: SchemaGetter.transform((value: boolean | undefined) => value),
      }),
    ),
  )
}

const providerSectionCacheSchema = providerSectionSchema.mapFields(fields => ({
  ...fields,
  durable: normalizeOptionalFlag(fields.durable, value => Boolean(value)),
  prEvidenceV2: normalizeOptionalFlag(fields.prEvidenceV2, value => value === true),
}))

const sessionCacheFileSchema = sessionCacheSchema.mapFields(fields => ({
  ...fields,
  providers: Schema.mutableKey(Schema.Record(Schema.String, Schema.mutableKey(providerSectionCacheSchema))),
  complete: normalizeOptionalFlag(fields.complete, value => value === true),
}))
const decodeSessionCacheFile = Schema.decodeUnknownResult(sessionCacheFileSchema)

function decodeCachedFile(value: unknown): CachedFile | null {
  const decoded = decodeCachedFileResult(value)
  return decoded._tag === 'Success' ? decoded.success : null
}

function decodeCache(value: unknown): SessionCache | null {
  const decoded = decodeSessionCacheFile(value)
  if (decoded._tag === 'Failure' || decoded.success.version !== CACHE_VERSION) return null
  return decoded.success
}

// Newest first: each version already carries the older ones' orphans. A CACHE_VERSION bump must add the previous
// version here, or spend from deleted transcripts, which cannot be parsed again, vanishes.
const PRIOR_CACHE_VERSIONS = [6, 5] as const

function priorCacheFile(version: number): string {
  return `session-cache.v${version}.json`
}

// Checks the envelope only: files are validated one by one, so a corrupt entry does not drop the rest.
function isCacheEnvelope(
  raw: unknown,
  version: number,
): raw is { version: number; providers: Record<string, unknown> } {
  if (!raw || typeof raw !== 'object') return false
  const o = raw as Record<string, unknown>
  return (
    o['version'] === version && !!o['providers'] && typeof o['providers'] === 'object' && !Array.isArray(o['providers'])
  )
}

const parseJsonEffect = (text: string): Effect.Effect<unknown, Error> =>
  Effect.try({
    try: () => JSON.parse(text) as unknown,
    catch: error => (error instanceof Error ? error : new Error(String(error))),
  })

const readJsonFileEffect = (fs: FileSystem.FileSystem, path: string): Effect.Effect<unknown, Error> =>
  Effect.uninterruptible(fs.readFileString(path, 'utf-8')).pipe(Effect.flatMap(parseJsonEffect))

export const loadCacheEffect = Effect.fn('loadCacheEffect')(function* (): Effect.fn.Return<
  SessionCache,
  Error,
  AppConfig | FileSystem.FileSystem
> {
  const fs = yield* FileSystem.FileSystem
  const { paths } = yield* AppConfig
  const current = yield* readJsonFileEffect(fs, getCachePath(paths.cacheDir)).pipe(
    Effect.map(decodeCache),
    Effect.catch(() => Effect.succeed(null)),
  )
  return current ?? (yield* afterMissingVersionedCacheEffect(fs, paths))
})

const afterMissingVersionedCacheEffect = Effect.fn('afterMissingVersionedCacheEffect')(function* (
  fs: FileSystem.FileSystem,
  paths: AppPaths,
): Effect.fn.Return<SessionCache, Error, AppConfig | FileSystem.FileSystem> {
  const prior = yield* adoptNewestPriorCacheEffect(fs, paths)
  if (prior) return prior
  // A legacy file of another version is ignored; the legacy file itself is never modified.
  return yield* adoptLegacyCacheEffect(fs, paths.cacheDir)
})

const adoptLegacyCacheEffect = Effect.fn('adoptLegacyCacheEffect')(function* (
  fs: FileSystem.FileSystem,
  cacheDir: string,
): Effect.fn.Return<SessionCache, Error, AppConfig | FileSystem.FileSystem> {
  const decoded = yield* readJsonFileEffect(fs, getLegacyCachePath(cacheDir)).pipe(
    Effect.map(decodeCache),
    Effect.catch(() => Effect.succeed(null)),
  )
  if (!decoded) return emptyCache()
  yield* saveCacheEffect(decoded).pipe(Effect.catch(() => Effect.succeed(false)))
  return decoded
})

const adoptPriorCacheEffect = Effect.fn('adoptPriorCacheEffect')(function* (
  version: number,
  fs: FileSystem.FileSystem,
  paths: AppPaths,
): Effect.fn.Return<SessionCache | null, Error, FileSystem.FileSystem> {
  const parsed = yield* readJsonFileEffect(fs, join(paths.cacheDir, priorCacheFile(version))).pipe(
    Effect.catch(() => Effect.succeed(null)),
  )
  if (!isCacheEnvelope(parsed, version)) return null

  const migrated: SessionCache = { version: CACHE_VERSION, providers: {}, complete: false }
  for (const [provider, section] of Object.entries(parsed.providers)) {
    if (!section || typeof section !== 'object') continue
    const rawFiles = (section as Record<string, unknown>)['files']
    const files: Record<string, CachedFile> = {}
    if (rawFiles && typeof rawFiles === 'object' && !Array.isArray(rawFiles)) {
      for (const [path, file] of Object.entries(rawFiles as Record<string, unknown>)) {
        const decodedFile = decodeCachedFile(file)
        if (!decodedFile?.prLinks?.length) continue
        const sourceExists = yield* Effect.uninterruptible(fs.stat(path)).pipe(
          Effect.as(true),
          Effect.catch(() => Effect.succeed(false)),
        )
        if (!sourceExists) files[path] = decodedFile
      }
    }
    migrated.providers[provider] = {
      envFingerprint: computeEnvFingerprint(provider, paths),
      files,
      ...((section as Record<string, unknown>)['durable'] ? { durable: true } : {}),
    }
  }
  return migrated
})

const adoptNewestPriorCacheEffect = Effect.fn('adoptNewestPriorCacheEffect')(function* (
  fs: FileSystem.FileSystem,
  paths: AppPaths,
): Effect.fn.Return<SessionCache | null, Error, FileSystem.FileSystem> {
  let merged: SessionCache | null = null
  for (const version of [...PRIOR_CACHE_VERSIONS].sort((a, b) => a - b)) {
    const adopted = yield* adoptPriorCacheEffect(version, fs, paths)
    if (!adopted) continue
    if (!merged) {
      merged = adopted
      continue
    }
    for (const [provider, section] of Object.entries(adopted.providers)) {
      const existing = merged.providers[provider]
      if (!existing) merged.providers[provider] = section
      else {
        Object.assign(existing.files, section.files)
        if (section.durable) existing.durable = true
      }
    }
  }
  return merged
})

export const saveCacheEffect = Effect.fn('saveCacheEffect')(function* (
  cache: SessionCache,
  verifyStillOwner?: () => Effect.Effect<boolean, Error>,
): Effect.fn.Return<boolean, Error, AppConfig | FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem
  const cacheDir = (yield* AppConfig).paths.cacheDir
  yield* Effect.uninterruptible(fs.makeDirectory(cacheDir, { recursive: true }))
  delete (cache as { _dirty?: boolean })._dirty
  return yield* writeFileAtomic(getCachePath(cacheDir), JSON.stringify(cache), {
    mode: 0o600,
    ...(verifyStillOwner ? { commitIf: Effect.suspend(verifyStillOwner) } : {}),
  })
})

// Covers the transcript only. Kiro keeps credits and model ids in a companion file: if that is written after the
// last transcript change, the turn stays cached with fallback values.

// Untraced: runs once per session file in every scan.
export const fingerprintFileEffect: (filePath: string) => Effect.Effect<FileFingerprint | null, Error> =
  Effect.fnUntraced(function* (filePath: string) {
    const paths = [filePath]
    const hashIdx = filePath.indexOf('#')
    if (hashIdx > 0) paths.push(filePath.slice(0, hashIdx))
    const colonIdx = filePath.lastIndexOf(':')
    if (colonIdx > 0) paths.push(filePath.slice(0, colonIdx))
    for (const path of [...new Set(paths)]) {
      // Native stat because File.Info exposes bigint device and inode values, while the persisted fingerprint uses
      // numbers.
      const result = yield* Effect.uninterruptible(
        Effect.tryPromise({
          try: () => nativeStat(path),
          catch: error => (error instanceof Error ? error : new Error(String(error))),
        }),
      ).pipe(
        Effect.map(s => ({ dev: s.dev, ino: s.ino, mtimeMs: s.mtimeMs, sizeBytes: s.size })),
        Effect.catch(() => Effect.succeed(null)),
      )
      if (result) return result
    }
    return null
  })

export {
  mergeCallByDedupKey,
  type ReconcileAction,
  reconcileFile,
} from '@watchtower/core/ingestion/reconciliation/session-cache-policy'

export const cleanupOrphanedTempFilesEffect = Effect.fn('cleanupOrphanedTempFilesEffect')(
  function* (): Effect.fn.Return<void, Error, AppConfig | FileSystem.FileSystem> {
    const fs = yield* FileSystem.FileSystem
    const dir = (yield* AppConfig).paths.cacheDir
    const entries = yield* Effect.uninterruptible(fs.readDirectory(dir)).pipe(
      Effect.catch(() => Effect.succeed([] as string[])),
    )
    const now = yield* Effect.clockWith(clock => clock.currentTimeMillis)
    const prefix = `${CACHE_FILE}.`
    for (const entry of entries) {
      if (!entry.startsWith(prefix) || !entry.endsWith('.tmp')) continue
      const fullPath = join(dir, entry)
      const s = yield* Effect.uninterruptible(fs.stat(fullPath)).pipe(Effect.catch(() => Effect.succeed(null)))
      const modifiedAt = s ? Option.getOrUndefined(s.mtime) : undefined
      if (modifiedAt && now - modifiedAt.getTime() > TEMP_FILE_MAX_AGE_MS) {
        yield* Effect.uninterruptible(fs.remove(fullPath, { force: true })).pipe(Effect.catch(() => Effect.void))
      }
    }
  },
)

// Stops two processes from parsing the full history at once. Only an optimization: when in doubt, parse without the
// lock, so it can never block a cold start.

const HYDRATION_LOCK_FILE = 'hydrating.lock'
const LOCK_FRESH_MS = 15 * 60_000
const LOCK_WAIT_MAX_MS = 10 * 60_000
const LOCK_POLL_MS = 250
const coldHydrationPermit = Semaphore.makeUnsafe(1)

type LockRecord = { pid: number; at: number }
const lockRecordSchema = Schema.Struct({ pid: Schema.Number, at: Schema.Number })
const decodeLockRecord = Schema.decodeUnknownResult(lockRecordSchema)
export type HydrationHandleEffect = { waited: boolean; release: Effect.Effect<void, Error> }

function lockPathIn(cacheDir: string): string {
  return join(cacheDir, HYDRATION_LOCK_FILE)
}

// Our own pid never counts as a holder: waiting on ourselves would hang. EPERM means the process is alive but owned
// by another user.
function pidLooksAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

const readLockRecordEffect = (fs: FileSystem.FileSystem, lockPath: string): Effect.Effect<LockRecord | null, Error> =>
  readJsonFileEffect(fs, lockPath).pipe(
    Effect.map(value => {
      const decoded = decodeLockRecord(value)
      return decoded._tag === 'Success' ? decoded.success : null
    }),
    Effect.catch(() => Effect.succeed(null)),
  )

const writeOurLockEffect = (fs: FileSystem.FileSystem, cacheDir: string): Effect.Effect<boolean, Error> =>
  Effect.gen(function* () {
    yield* Effect.uninterruptible(fs.makeDirectory(cacheDir, { recursive: true }))
    const result = yield* fs
      .writeFileString(lockPathIn(cacheDir), JSON.stringify({ pid: process.pid, at: Date.now() }), {
        flag: 'wx',
        mode: 0o600,
      })
      .pipe(
        Effect.as(true),
        Effect.catch(() => Effect.succeed(false)),
      )
    return result
  }).pipe(Effect.catch(() => Effect.succeed(false)))

const removeOurLockEffect = (fs: FileSystem.FileSystem, lockPath: string): Effect.Effect<void, never> =>
  Effect.uninterruptible(
    readLockRecordEffect(fs, lockPath).pipe(
      Effect.flatMap(current =>
        current?.pid === process.pid
          ? Effect.uninterruptible(fs.remove(lockPath, { force: true })).pipe(Effect.catch(() => Effect.void))
          : Effect.void,
      ),
    ),
  ).pipe(Effect.catch(() => Effect.void))

// Synchronous because a signal handler cannot await.
function removeOurLockSync(): void {
  const lockPath = signalLockPath
  if (lockPath === undefined) return
  try {
    const parsed = JSON.parse(readFileSync(lockPath, 'utf-8')) as Partial<LockRecord>
    if (parsed?.pid === process.pid) unlinkSync(lockPath)
  } catch {
    /* best effort: already gone */
  }
}

// Removes our lock on a catchable signal, then re-raises it to keep the default exit. After SIGKILL the next cold
// start takes over the stale lock.
let signalCleanupArmed = false
let signalLockPath: string | undefined
function armSignalCleanup(lockPath: string): void {
  signalLockPath = lockPath
  if (signalCleanupArmed) return
  signalCleanupArmed = true
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, () => {
      removeOurLockSync()
      process.kill(process.pid, sig)
    })
  }
}

const noopHydrationEffect: HydrationHandleEffect = { waited: false, release: Effect.void }

/**
 * Pass `isCold` only when the cache is empty.
 * `waited: true` means another process hydrated: reload the cache instead of parsing. Otherwise parse, then call
 * `release()` in a finally.
 */
export const beginColdHydrationEffect = Effect.fn('beginColdHydrationEffect')(function* (
  isCold: boolean,
): Effect.fn.Return<HydrationHandleEffect, Error, AppConfig | FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem
  if (!isCold) return noopHydrationEffect
  const cacheDir = (yield* AppConfig).paths.cacheDir
  const lockPath = lockPathIn(cacheDir)
  let ownsPermit = false
  let ownsLock = false
  let handedOff = false
  let waitedForLocalOwner = false
  const releasePermit = Effect.suspend(() => {
    if (!ownsPermit) return Effect.void
    ownsPermit = false
    return coldHydrationPermit.release(1).pipe(Effect.asVoid)
  })

  const claimLock = (): Effect.Effect<boolean, Error> =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        if (!(yield* writeOurLockEffect(fs, cacheDir))) return false
        ownsLock = true
        armSignalCleanup(lockPath)
        return true
      }),
    )

  const acquire = Effect.gen(function* () {
    if (waitedForLocalOwner) return { waited: true }
    if (yield* claimLock()) return { waited: false }
    const existing = yield* readLockRecordEffect(fs, lockPath)
    const now = yield* Effect.clockWith(clock => clock.currentTimeMillis)
    if (existing && now - existing.at < LOCK_FRESH_MS && pidLooksAlive(existing.pid)) {
      const deadline = now + LOCK_WAIT_MAX_MS
      let takeover = false
      while ((yield* Effect.clockWith(clock => clock.currentTimeMillis)) < deadline) {
        yield* Effect.sleep(`${LOCK_POLL_MS} millis`)
        const current = yield* readLockRecordEffect(fs, lockPath)
        if (!current) break
        const time = yield* Effect.clockWith(clock => clock.currentTimeMillis)
        if (time - current.at >= LOCK_FRESH_MS || !pidLooksAlive(current.pid)) {
          takeover = true
          break
        }
      }
      if (takeover) {
        yield* Effect.uninterruptible(fs.remove(lockPath, { force: true })).pipe(Effect.catch(() => Effect.void))
        if (yield* claimLock()) return { waited: false }
      }
      return { waited: true }
    }
    yield* Effect.uninterruptible(fs.remove(lockPath, { force: true })).pipe(Effect.catch(() => Effect.void))
    yield* claimLock()
    return { waited: false }
  })

  return yield* Effect.uninterruptibleMask(restore => {
    const finishAcquisition = (): Effect.Effect<HydrationHandleEffect, Error> =>
      restore(acquire).pipe(
        Effect.catch(() => Effect.succeed({ waited: false })),
        Effect.map(({ waited }) => {
          let released = false
          handedOff = true
          return {
            waited,
            release: Effect.suspend(() => {
              if (released) return Effect.void
              released = true
              return (ownsLock ? removeOurLockEffect(fs, lockPath) : Effect.void).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    ownsLock = false
                  }).pipe(Effect.flatMap(() => releasePermit)),
                ),
              )
            }),
          }
        }),
        Effect.ensuring(
          Effect.suspend(() =>
            handedOff
              ? Effect.void
              : (ownsLock ? removeOurLockEffect(fs, lockPath) : Effect.void).pipe(Effect.ensuring(releasePermit)),
          ),
        ),
      )
    return restore(coldHydrationPermit.takeIfAvailable(1)).pipe(
      Effect.flatMap(acquired => {
        if (acquired) ownsPermit = true
        else {
          waitedForLocalOwner = true
          return restore(coldHydrationPermit.take(1)).pipe(
            Effect.flatMap(() => {
              ownsPermit = true
              return finishAcquisition()
            }),
          )
        }
        return finishAcquisition()
      }),
    )
  })
})
