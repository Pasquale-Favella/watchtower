import { createHash } from 'crypto'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import * as Schema from 'effect/Schema'
import { readdirSync, statSync } from 'fs'
import { readdir, readFile, stat } from 'fs/promises'
import { homedir } from 'os'
import { basename, delimiter as pathDelimiter, join, resolve } from 'path'

import { type AppConfig, resolveAppPaths } from '../config/app-config.js'
import { type AppPaths, overrideFor, platformFor } from '../config/environment.js'
import { reportProviderIssue } from '../ingestion/file-errors.js'
import { getShortModelName } from '../pricing/models.js'
import type { DiscoverableProvider, ProbeRoot, ProviderScanContext, SessionSource } from './types.js'

const decodeString = Schema.decodeUnknownResult(Schema.String)

export type ClaudeConfigSource = {
  id: string
  label: string
  path: string
}

function expandHome(p: string): string {
  if (p === '~') return homedir()
  if (p.startsWith('~/') || p.startsWith('~\\')) return join(homedir(), p.slice(2))
  return p
}

function dedupeResolved(paths: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const p of paths) {
    if (!seen.has(p)) {
      seen.add(p)
      out.push(p)
    }
  }
  return out
}

function claudeConfigSourceId(path: string): string {
  return 'claude-config:' + createHash('sha256').update(path).digest('hex').slice(0, 16)
}

function baseClaudeConfigLabel(path: string): string {
  const normalized = resolve(path)
  if (normalized === resolve(join(homedir(), '.claude'))) return 'Default Claude'
  const name = basename(normalized).replace(/^\./, '').trim()
  return name || normalized
}

function makeUniqueLabels(sources: ClaudeConfigSource[]): ClaudeConfigSource[] {
  const counts = new Map<string, number>()
  for (const source of sources) counts.set(source.label, (counts.get(source.label) ?? 0) + 1)
  if (![...counts.values()].some(count => count > 1)) return sources

  const seen = new Map<string, number>()
  return sources.map(source => {
    if ((counts.get(source.label) ?? 0) <= 1) return source
    const index = (seen.get(source.label) ?? 0) + 1
    seen.set(source.label, index)
    return { ...source, label: `${source.label} ${index}` }
  })
}

const writable = Schema.mutableKey
const claudeConfigSchema = Schema.Struct({
  claudeConfigDirs: writable(Schema.optional(Schema.mutable(Schema.Array(Schema.Unknown)))),
})
const claudeConfigJsonSchema = Schema.fromJsonString(claudeConfigSchema)
const decodeClaudeConfigJson = Schema.decodeUnknownEffect(claudeConfigJsonSchema)
const coworkSpacesContainerSchema = Schema.Struct({ spaces: writable(Schema.mutable(Schema.Array(Schema.Unknown))) })
const decodeCoworkSpacesContainerJson = Schema.decodeUnknownEffect(Schema.fromJsonString(coworkSpacesContainerSchema))
const coworkSpaceSchema = Schema.Struct({ id: writable(Schema.String), name: writable(Schema.String) })
const decodeCoworkSpace = Schema.decodeUnknownEffect(coworkSpaceSchema)
const coworkSessionSchema = Schema.Struct({
  spaceId: writable(Schema.optional(Schema.Unknown)),
  userSelectedFolders: writable(Schema.optional(Schema.mutable(Schema.Array(Schema.Unknown)))),
  title: writable(Schema.optional(Schema.Unknown)),
})
const decodeCoworkSessionJson = Schema.decodeUnknownEffect(Schema.fromJsonString(coworkSessionSchema))

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause), { cause })
}

/** One malformed optional field must not drop its valid siblings. */
function decodeOptionalString(value: unknown): string | undefined {
  const decoded = decodeString(value)
  return Result.isSuccess(decoded) ? decoded.success : undefined
}

function claudeFileIo<A>(operation: () => Promise<A>): Effect.Effect<A, Error> {
  return Effect.uninterruptible(Effect.tryPromise({ try: operation, catch: toError }))
}

function readClaudeFile(path: string): Effect.Effect<string, Error> {
  return claudeFileIo(() => readFile(path, 'utf-8'))
}

export const getClaudeConfigDirsEffect = Effect.fnUntraced(function* (
  context?: ProviderScanContext,
  pinnedPaths?: AppPaths,
): Effect.fn.Return<string[], Error, AppConfig> {
  const paths = yield* resolveAppPaths(pinnedPaths)
  const multi = overrideFor(paths, 'CLAUDE_CONFIG_DIRS')
  if (multi !== undefined && multi !== '') {
    const dirs = multi
      .split(pathDelimiter)
      .map(value => value.trim())
      .filter(value => value.length > 0)
      .map(value => resolve(expandHome(value)))
    if (dirs.length > 0) return dedupeResolved(dirs)
  }

  const single = overrideFor(paths, 'CLAUDE_CONFIG_DIR')
  if (single !== undefined && single !== '') return [resolve(expandHome(single))]

  const configRead = yield* Effect.result(readClaudeFile(join(homedir(), '.config', 'watchtower', 'config.json')))
  if (Result.isSuccess(configRead)) {
    const decoded = yield* decodeClaudeConfigJson(configRead.success).pipe(Effect.catch(() => Effect.succeed(null)))
    if (decoded?.claudeConfigDirs) {
      const dirs = decoded.claudeConfigDirs
        .map(decodeOptionalString)
        .filter((value): value is string => value !== undefined && value.trim().length > 0)
        .map(value => resolve(expandHome(value.trim())))
      if (dirs.length > 0) return dedupeResolved(dirs)
    }
  }
  return [join(homedir(), '.claude')]
})

const discoverClaudeConfigSourcesEffect = Effect.fnUntraced(function* (
  context?: ProviderScanContext,
): Effect.fn.Return<ClaudeConfigSource[], Error, AppConfig> {
  const dirs = yield* getClaudeConfigDirsEffect(context)
  return makeUniqueLabels(
    dirs.map(path => ({
      id: claudeConfigSourceId(path),
      label: baseClaudeConfigLabel(path),
      path,
    })),
  )
})

// Filesystem changes under the same key intentionally do not invalidate this cache.
const desktopSessionsDirsCache = new Map<string, string[]>()

function cacheDesktopSessionsDirs(key: string, candidates: string[]): string[] {
  const dirs = dedupeResolved(candidates.map(candidate => resolve(candidate)))
  desktopSessionsDirsCache.set(key, dirs)
  return [...dirs]
}

export function getDesktopSessionsDirs(paths: AppPaths): string[] {
  const override = overrideFor(paths, 'WATCHTOWER_DESKTOP_SESSIONS_DIR')
  // `trim() || default` on purpose: an empty or blank variable means the default here.
  const platformEnv = platformFor(paths)
  const appDataInput = platformEnv.appData
  const localAppDataInput = platformEnv.localAppData
  const platform = process.platform
  const cacheKey = JSON.stringify([platform, override ?? null, appDataInput ?? null, localAppDataInput ?? null])
  const cached = desktopSessionsDirsCache.get(cacheKey)
  if (cached) return [...cached]

  if (override) return cacheDesktopSessionsDirs(cacheKey, [override])
  if (platform === 'darwin') {
    return cacheDesktopSessionsDirs(cacheKey, [
      join(homedir(), 'Library', 'Application Support', 'Claude', 'local-agent-mode-sessions'),
    ])
  }
  if (platform === 'win32') {
    const appData = appDataInput?.trim()
    const candidates = [join(appData || join(homedir(), 'AppData', 'Roaming'), 'Claude', 'local-agent-mode-sessions')]

    const localAppData = localAppDataInput?.trim()
    const packagesDir = join(localAppData || join(homedir(), 'AppData', 'Local'), 'Packages')
    try {
      const entries = readdirSync(packagesDir, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && (entry.name.startsWith('Claude_') || entry.name.includes('.Claude_')))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

      for (const entry of entries) {
        const sessionsDir = join(
          packagesDir,
          entry.name,
          'LocalCache',
          'Roaming',
          'Claude',
          'local-agent-mode-sessions',
        )
        try {
          if (statSync(sessionsDir).isDirectory()) candidates.push(sessionsDir)
        } catch {
          // The package vanished or became unreadable during the scan.
        }
      }
    } catch {
      // No MSIX packages.
    }

    return cacheDesktopSessionsDirs(cacheKey, candidates)
  }
  return cacheDesktopSessionsDirs(cacheKey, [join(homedir(), '.config', 'Claude', 'local-agent-mode-sessions')])
}

const findDesktopProjectDirsEffect = Effect.fnUntraced(function* (base: string): Effect.fn.Return<string[], Error> {
  const results: string[] = []
  const walk = Effect.fnUntraced(function* (dir: string, depth: number): Effect.fn.Return<void, Error> {
    if (depth > 8) return
    const entriesResult = yield* Effect.result(claudeFileIo(() => readdir(dir)))
    if (Result.isFailure(entriesResult)) return
    for (const entry of entriesResult.success) {
      if (entry === 'node_modules' || entry === '.git') continue
      const full = join(dir, entry)
      const statResult = yield* Effect.result(claudeFileIo(() => stat(full)))
      if (Result.isFailure(statResult) || !statResult.success.isDirectory()) continue
      if (entry === 'projects') {
        const projectEntries = yield* Effect.result(claudeFileIo(() => readdir(full)))
        if (Result.isFailure(projectEntries)) continue
        for (const projectEntry of projectEntries.success) {
          const projectPath = join(full, projectEntry)
          const projectStat = yield* Effect.result(claudeFileIo(() => stat(projectPath)))
          if (Result.isSuccess(projectStat) && projectStat.success.isDirectory()) results.push(projectPath)
        }
      } else {
        yield* walk(full, depth + 1)
      }
    }
  })
  yield* walk(base, 0)
  return results
})

// Cowork layout: `<base>/<appId>/<workspaceId>/local_<sessionId>/.claude/projects/<slug>`. The project name comes
// from the sibling `local_<sessionId>.json` (spaceId) and `spaces.json` (id to name).

const spacesJsonCache = new Map<string, CoworkSpacesFile | null>()

type CoworkSpace = typeof coworkSpaceSchema.Type
type CoworkSpacesFile = { spaces: CoworkSpace[] }

const loadSpacesJsonEffect = Effect.fnUntraced(function* (
  workspaceDir: string,
): Effect.fn.Return<CoworkSpacesFile | null, Error> {
  if (spacesJsonCache.has(workspaceDir)) return spacesJsonCache.get(workspaceDir) ?? null
  const read = yield* Effect.result(readClaudeFile(join(workspaceDir, 'spaces.json')))
  if (Result.isFailure(read)) {
    spacesJsonCache.set(workspaceDir, null)
    return null
  }
  const container = yield* decodeCoworkSpacesContainerJson(read.success).pipe(Effect.catch(() => Effect.succeed(null)))
  const spaces: CoworkSpace[] = []
  for (const candidate of container?.spaces ?? []) {
    const decoded = yield* decodeCoworkSpace(candidate).pipe(Effect.catch(() => Effect.succeed(null)))
    if (decoded) spaces.push(decoded)
  }
  const result = container ? { spaces } : null
  spacesJsonCache.set(workspaceDir, result)
  return result
})

const resolveCoworkSpaceNameEffect = Effect.fnUntraced(function* (
  workspaceDir: string,
  sessionId: string,
): Effect.fn.Return<string | null, Error> {
  const [spacesFile, sessionMetaRead] = yield* Effect.all([
    loadSpacesJsonEffect(workspaceDir),
    Effect.result(readClaudeFile(join(workspaceDir, `${sessionId}.json`))),
  ])
  if (Result.isFailure(sessionMetaRead)) return null
  const meta = yield* decodeCoworkSessionJson(sessionMetaRead.success).pipe(Effect.catch(() => Effect.succeed(null)))
  if (!meta) return null
  const spaceId = decodeOptionalString(meta.spaceId)
  if (spaceId !== undefined && spacesFile) {
    const spaceName = spacesFile.spaces.find(space => space.id === spaceId)?.name
    if (spaceName) return spaceName
  }
  const folder = decodeOptionalString(meta.userSelectedFolders?.[0])
  if (folder !== undefined) return basename(folder)
  const title = decodeOptionalString(meta.title)?.trim()
  if (title) return title
  return null
})

const discoverClaudeSessionsEffect = Effect.fnUntraced(function* (
  context?: ProviderScanContext,
): Effect.fn.Return<SessionSource[], Error, AppConfig> {
  const sources: SessionSource[] = []
  const seenProjectDirs = new Set<string>()
  const configSources = yield* discoverClaudeConfigSourcesEffect(context)
  let anyDirReadable = false

  for (const configSource of configSources) {
    const projectsDir = join(configSource.path, 'projects')
    const entriesRead = yield* Effect.result(claudeFileIo(() => readdir(projectsDir)))
    if (Result.isFailure(entriesRead)) {
      // Not fatal: CLAUDE_CONFIG_DIRS may list a stale path beside a real one.
      continue
    }
    anyDirReadable = true
    for (const dirName of entriesRead.success) {
      const dirPath = join(projectsDir, dirName)
      // Two config folders can reach the same directory through symlinks.
      const resolved = resolve(dirPath)
      if (seenProjectDirs.has(resolved)) continue
      const dirStat = yield* Effect.result(claudeFileIo(() => stat(dirPath)))
      if (Result.isFailure(dirStat) || !dirStat.success.isDirectory()) continue
      seenProjectDirs.add(resolved)
      // The same slug in different config folders must give the same `project`, so the parser merges their
      // sessions.
      sources.push({
        path: dirPath,
        project: dirName,
        provider: 'claude',
        sourceId: configSource.id,
        sourceLabel: configSource.label,
        sourcePath: configSource.path,
        sourceKind: 'claude-config',
      })
    }
  }

  // Usually a wrong list delimiter: `:` typed on Windows, which expects `;`, gives one path that does not exist.
  const paths = yield* resolveAppPaths(undefined)
  const explicitMulti = overrideFor(paths, 'CLAUDE_CONFIG_DIRS')
  if (!anyDirReadable && explicitMulti !== undefined && explicitMulti !== '' && configSources.length > 0) {
    // Never report the configured paths themselves.
    yield* Effect.sync(() => reportProviderIssue('claude', 'config-unreadable'))
  }

  for (const desktopBase of getDesktopSessionsDirs(paths)) {
    const desktopDirs = yield* findDesktopProjectDirsEffect(desktopBase)
    const sep = desktopBase.includes('\\') ? '\\' : '/'
    // Desktop sessions belong to no config folder. Without their own source, the per-config totals would not add up
    // to All.
    const desktopSourceId =
      'claude-desktop:' + createHash('sha256').update(resolve(desktopBase)).digest('hex').slice(0, 16)
    for (const dirPath of desktopDirs) {
      const resolved = resolve(dirPath)
      if (seenProjectDirs.has(resolved)) continue
      seenProjectDirs.add(resolved)

      let projectName = basename(dirPath)
      const resolvedBase = resolve(desktopBase)
      if (resolved.startsWith(resolvedBase + sep) || resolved.startsWith(resolvedBase + '/')) {
        const rel = resolved.slice(resolvedBase.length + 1)
        const parts = rel.split(/[/\\]/)
        const [appId, workspaceId, sessionId, configDir, projectsDir] = parts
        if (
          parts.length >= 6 &&
          appId &&
          workspaceId &&
          sessionId?.startsWith('local_') &&
          configDir === '.claude' &&
          projectsDir === 'projects'
        ) {
          const workspaceDir = join(resolvedBase, appId, workspaceId)
          const spaceName = yield* resolveCoworkSpaceNameEffect(workspaceDir, sessionId)
          if (spaceName) projectName = spaceName
        }
      }

      sources.push({
        path: dirPath,
        project: projectName,
        provider: 'claude',
        sourceId: desktopSourceId,
        sourceLabel: 'Claude Desktop',
        sourcePath: desktopBase,
        sourceKind: 'claude-desktop',
      })
    }
  }

  return sources
})

export const claude: DiscoverableProvider = {
  name: 'claude',
  displayName: 'Claude',

  modelDisplayName(model: string): string {
    return getShortModelName(model)
  },

  toolDisplayName(rawTool: string): string {
    return rawTool
  },

  probeRootsEffect: Effect.fnUntraced(function* (): Effect.fn.Return<ProbeRoot[], Error, AppConfig> {
    const dirs = yield* getClaudeConfigDirsEffect()
    const roots: ProbeRoot[] = dirs.map(dir => ({ path: join(dir, 'projects'), label: 'projects' }))
    roots.push(...getDesktopSessionsDirs(yield* resolveAppPaths(undefined)).map(path => ({ path, label: 'desktop' })))
    return roots
  }),

  discoverSessionsEffect: discoverClaudeSessionsEffect,
}
