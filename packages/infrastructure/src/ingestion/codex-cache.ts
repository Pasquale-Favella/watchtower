import { catchUnlessScanAborted } from '@watchtower/core/ingestion/reconciliation/scan-control'
import { type ParsedProviderCall, parsedProviderCallSchema } from '@watchtower/shared/schemas/providers'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Schema from 'effect/Schema'
import { stat } from 'fs/promises'
import { join } from 'path'

import { type AppConfig, configuredCacheDir } from '../config/app-config.js'
import { writeFileAtomic } from '../filesystem/atomic-write.js'
import { isRecoverableCacheFailure } from './cache-failure.js'

// Bump when the Codex parser extracts new facts, so unchanged session files are parsed again.
const CODEX_CACHE_VERSION = 8
const CACHE_FILE = 'codex-results.json'

export type FileFingerprint = { mtimeMs: number; sizeBytes: number }

const finiteNumber = Schema.Number.pipe(Schema.check(Schema.isFinite()))
const fileEntrySchema = Schema.Struct({
  mtimeMs: finiteNumber,
  sizeBytes: finiteNumber,
  project: Schema.String,
  calls: Schema.mutable(Schema.Array(parsedProviderCallSchema)),
})
const resultCacheSchema = Schema.Struct({
  version: Schema.Literal(CODEX_CACHE_VERSION),
  files: Schema.mutableKey(Schema.Record(Schema.String, Schema.mutableKey(fileEntrySchema))),
})
const encodeResultCache = Schema.encodeUnknownEffect(resultCacheSchema)
const resultCacheJsonSchema = Schema.fromJsonString(resultCacheSchema)
const decodeResultCacheJson = Schema.decodeUnknownEffect(resultCacheJsonSchema)
type FileEntry = typeof fileEntrySchema.Type
type ResultCache = typeof resultCacheSchema.Type

function getCachePath(cacheDir: string): string {
  return join(cacheDir, CACHE_FILE)
}

let memCache: ResultCache | null = null

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause))
}

const loadCacheEffect = Effect.fnUntraced(function* (): Effect.fn.Return<
  ResultCache,
  Error,
  AppConfig | FileSystem.FileSystem
> {
  if (memCache) return memCache
  const fs = yield* FileSystem.FileSystem
  const cachePath = getCachePath(yield* configuredCacheDir)
  const raw = yield* Effect.uninterruptible(fs.readFileString(cachePath, 'utf-8')).pipe(
    Effect.catch(() => Effect.succeed(null as string | null)),
  )
  const decoded = raw === null ? null : yield* decodeResultCacheJson(raw).pipe(Effect.catch(() => Effect.succeed(null)))
  // A corrupt cache is rejected whole and rebuilt: skipping bad calls would look like valid, empty results.
  memCache = decoded ?? { version: CODEX_CACHE_VERSION, files: {} }
  return memCache
})

function getEntry(cache: ResultCache, filePath: string, fp: FileFingerprint): FileEntry | null {
  if (!Object.hasOwn(cache.files, filePath)) return null
  const entry = cache.files[filePath]
  if (entry && entry.mtimeMs === fp.mtimeMs && entry.sizeBytes === fp.sizeBytes) return entry
  return null
}

export type CodexCacheLookup = { calls: ParsedProviderCall[] | null; fingerprint: FileFingerprint | null }

function fingerprintEffect(filePath: string): Effect.Effect<FileFingerprint, Error> {
  return Effect.uninterruptible(
    Effect.tryPromise({
      try: () => stat(filePath).then(s => ({ mtimeMs: s.mtimeMs, sizeBytes: s.size })),
      catch: toError,
    }),
  )
}

export const lookupCachedCodexResultsEffect = Effect.fn('lookupCachedCodexResultsEffect')(function* (
  filePath: string,
): Effect.fn.Return<CodexCacheLookup, Error, AppConfig | FileSystem.FileSystem> {
  const fingerprint = yield* fingerprintEffect(filePath).pipe(catchUnlessScanAborted(() => Effect.succeed(null)))
  if (!fingerprint) return { calls: null, fingerprint: null }
  const cache = yield* loadCacheEffect()
  const entry = getEntry(cache, filePath, fingerprint)
  return { calls: entry?.calls ?? null, fingerprint }
})

export const getCachedCodexProjectEffect = Effect.fn('getCachedCodexProjectEffect')(function* (
  filePath: string,
): Effect.fn.Return<string | null, Error, AppConfig | FileSystem.FileSystem> {
  const fingerprint = yield* fingerprintEffect(filePath).pipe(catchUnlessScanAborted(() => Effect.succeed(null)))
  if (!fingerprint) return null
  const cache = yield* loadCacheEffect()
  return getEntry(cache, filePath, fingerprint)?.project ?? null
})

export const writeCachedCodexResultsEffect = Effect.fn('writeCachedCodexResultsEffect')(function* (
  filePath: string,
  project: string,
  calls: ParsedProviderCall[],
  fingerprint: FileFingerprint,
): Effect.fn.Return<void, Error, AppConfig | FileSystem.FileSystem> {
  const cache = yield* loadCacheEffect()
  cache.files[filePath] = {
    mtimeMs: fingerprint.mtimeMs,
    sizeBytes: fingerprint.sizeBytes,
    project,
    calls,
  }
})

export const flushCodexCacheEffect = Effect.fn('flushCodexCacheEffect')(
  function* (): Effect.fn.Return<void, Error, AppConfig | import('effect/Scope').Scope | FileSystem.FileSystem> {
    if (!memCache) return
    const fs = yield* FileSystem.FileSystem
    const original = memCache
    const originalFiles = { ...original.files }
    const cache = { ...original, files: { ...originalFiles } }
    const missing = new Set<string>()
    for (const path of Object.keys(cache.files)) {
      const exists = yield* fingerprintEffect(path).pipe(
        Effect.map(() => true),
        catchUnlessScanAborted(() => Effect.succeed(false)),
      )
      if (!exists) missing.add(path)
    }
    if (missing.size > 0) {
      cache.files = Object.fromEntries(Object.entries(cache.files).filter(([path]) => !missing.has(path)))
    }
    const dir = yield* configuredCacheDir
    yield* Effect.uninterruptible(fs.makeDirectory(dir, { recursive: true }))
    const encoded = yield* encodeResultCache(cache)
    const payload = JSON.stringify(encoded)
    yield* writeFileAtomic(getCachePath(dir), payload, { mode: 0o600 })
    if (memCache === original) {
      const concurrentWrites = Object.fromEntries(
        Object.entries(original.files).filter(([path, entry]) => originalFiles[path] !== entry),
      )
      memCache = { ...cache, files: { ...cache.files, ...concurrentWrites } }
    } else if (memCache) {
      const unchangedEntriesEvicted = new Set(
        [...missing].filter(path => memCache?.files[path] === original.files[path]),
      )
      if (unchangedEntriesEvicted.size > 0) {
        memCache = {
          ...memCache,
          files: Object.fromEntries(
            Object.entries(memCache.files).filter(([path]) => !unchangedEntriesEvicted.has(path)),
          ),
        }
      }
    }
  },
  Effect.catchCause(cause => (isRecoverableCacheFailure(cause) ? Effect.void : Effect.failCause(cause))),
)
