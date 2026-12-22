import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { Effect } from 'effect'
import { afterAll, describe, expect, it } from 'vitest'

import type { AppConfig } from '../src/config/app-config.js'
import type { AppPaths, PlatformPaths, ProviderOverrides } from '../src/config/environment.js'
import { createCrushProvider, crush, getRegistryPath } from '../src/provider-adapters/crush.js'
import { createOpenDesignProvider, getOpenDesignDir } from '../src/provider-adapters/open-design.js'
import { createOpenCodeProvider, opencode } from '../src/provider-adapters/opencode.js'
import type { Provider } from '../src/provider-adapters/types.js'
import { discoverProviderSessions } from './fixtures/provider-effects.js'
import { ambientAppConfig, ambientAppPaths } from './support/app-config.js'

const NO_PLATFORM: PlatformPaths = {
  appData: null,
  localAppData: null,
  xdgConfigHome: null,
  xdgDataHome: null,
}

function pathsWith(overrides: ProviderOverrides, platform: PlatformPaths): AppPaths {
  return { ...ambientAppPaths(), overrides, platform }
}

const isWindows = process.platform === 'win32'
const posixShare = () => join(homedir(), '.local', 'share')
const windowsLocal = () => join(homedir(), 'AppData', 'Local')

/** Mirrored on purpose, to show the override did not take this branch. */
function platformBranch(localAppData: string | null, xdgDataHome: string | null): string {
  const base = isWindows ? (localAppData ?? windowsLocal()) : (xdgDataHome ?? posixShare())
  return join(base, 'crush', 'projects.json')
}

async function probeRootPath(provider: Provider<AppConfig>): Promise<string> {
  if (!provider.probeRootsEffect) throw new Error(`${provider.name} does not expose probe roots`)
  const roots = await Effect.runPromise(provider.probeRootsEffect().pipe(Effect.provide(ambientAppConfig)))
  expect(roots).toHaveLength(1)
  return roots[0]!.path
}

function ambientOpenCodeDataDir(): string {
  const override = process.env['OPENCODE_DATA_DIR']
  return override ? override : join(process.env['XDG_DATA_HOME'] ?? posixShare(), 'opencode')
}

describe('createOpenCodeProvider (OPENCODE_DATA_DIR / XDG_DATA_HOME seam)', () => {
  it('threaded override wins over the threaded XDG root (the fork case, issue #617)', async () => {
    const paths = pathsWith({ OPENCODE_DATA_DIR: '/fork/mimocode' }, { ...NO_PLATFORM, xdgDataHome: '/xdg/data' })
    // The override is the exact dir: no 'opencode' suffix, unlike the XDG branch.
    await expect(probeRootPath(createOpenCodeProvider(undefined, paths))).resolves.toBe('/fork/mimocode')
  })

  it('threaded XDG root is honored when no override is present', async () => {
    const paths = pathsWith({}, { ...NO_PLATFORM, xdgDataHome: '/xdg/data' })
    await expect(probeRootPath(createOpenCodeProvider(undefined, paths))).resolves.toBe(join('/xdg/data', 'opencode'))
  })

  it('a null platform root falls back to the homedir default (null parity with an unset env var)', async () => {
    const paths = pathsWith({}, NO_PLATFORM)
    await expect(probeRootPath(createOpenCodeProvider(undefined, paths))).resolves.toBe(join(posixShare(), 'opencode'))
  })

  it('a defined-empty override is falsy and falls through to the XDG root (truthy check kept)', async () => {
    // The snapshot keeps `''` verbatim; the reader's own falsy check turns it into the fallback.
    const paths = pathsWith({ OPENCODE_DATA_DIR: '' }, { ...NO_PLATFORM, xdgDataHome: '/xdg/data' })
    await expect(probeRootPath(createOpenCodeProvider(undefined, paths))).resolves.toBe(join('/xdg/data', 'opencode'))
  })

  it('a defined-empty XDG root still joins as the relative default (?? parity, never nulled)', async () => {
    const paths = pathsWith({}, { ...NO_PLATFORM, xdgDataHome: '' })
    await expect(probeRootPath(createOpenCodeProvider(undefined, paths))).resolves.toBe(join('', 'opencode'))
  })

  it('unthreaded resolves exactly what the two process.env reads resolved', async () => {
    await expect(probeRootPath(createOpenCodeProvider())).resolves.toBe(ambientOpenCodeDataDir())
  })

  it('the explicit dataDir test seam still wins over the snapshot', async () => {
    const paths = pathsWith({ OPENCODE_DATA_DIR: '/fork/mimocode' }, { ...NO_PLATFORM, xdgDataHome: '/xdg/data' })
    await expect(probeRootPath(createOpenCodeProvider('/explicit/base', paths))).resolves.toBe(
      join('/explicit/base', 'opencode'),
    )
  })

  it('the module singleton still resolves with no argument at all', async () => {
    expect(opencode.name).toBe('opencode')
    await expect(probeRootPath(opencode)).resolves.toBe(ambientOpenCodeDataDir())
  })
})

// `dbFilePrefix` is not visible through `probeRootsEffect`, so these cases plant two real databases and read the
// prefix back out of what discovery selects.
const SESSION_BY_DB: Readonly<Record<string, string>> = {
  'opencode.db': 'ses-opencode',
  'mimocode.db': 'ses-mimocode',
}
const tempDirs: string[] = []

function makeFixtureDb(dbPath: string, sessionId: string): void {
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(
      'CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_created INTEGER, time_archived INTEGER, parent_id TEXT)',
    )
    db.exec('CREATE TABLE message (session_id TEXT, id TEXT, time_created INTEGER, data BLOB)')
    db.exec('CREATE TABLE part (message_id TEXT, data BLOB)')
    db.prepare('INSERT INTO session (id, directory, title, time_created) VALUES (?, ?, ?, ?)').run(
      sessionId,
      '/tmp/project',
      'fixture',
      1,
    )
  } finally {
    db.close()
  }
}

/** `createOpenCodeProvider(base)` appends the 'opencode' subdirectory, so the databases live there. */
function makeFixtureDataDir(): string {
  const base = mkdtempSync(join(tmpdir(), 'tr-opencode-paths-'))
  tempDirs.push(base)
  const dataDir = join(base, 'opencode')
  mkdirSync(dataDir, { recursive: true })
  for (const [file, sessionId] of Object.entries(SESSION_BY_DB)) makeFixtureDb(join(dataDir, file), sessionId)
  return base
}

/** Split from the right, because a Windows path carries a drive colon. */
async function discoveredSessions(provider: Provider<AppConfig>): Promise<string[]> {
  const sources = await discoverProviderSessions(provider)
  return sources.map(source => source.path.slice(source.path.lastIndexOf(':') + 1)).sort()
}

function expectedForPrefix(prefix: string): string[] {
  return Object.entries(SESSION_BY_DB)
    .filter(([file]) => file.startsWith(prefix) && file.endsWith('.db'))
    .map(([, sessionId]) => sessionId)
    .sort()
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

describe('Open Design AppPaths seam', () => {
  const defaultRoot =
    process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'Open Design')
      : process.platform === 'win32'
        ? join(homedir(), 'AppData', 'Roaming', 'Open Design')
        : join(homedir(), '.config', 'Open Design')

  it('uses the registered snapshot override ahead of platform roots', () => {
    const paths = pathsWith({ WATCHTOWER_OPEN_DESIGN_DIR: '/snapshot/design' }, NO_PLATFORM)
    expect(getOpenDesignDir(paths)).toBe('/snapshot/design')
  })

  it('preserves the defined-empty override fallback', () => {
    const paths = pathsWith({ WATCHTOWER_OPEN_DESIGN_DIR: '' }, NO_PLATFORM)
    expect(getOpenDesignDir(paths)).toBe(defaultRoot)
  })

  it('uses the threaded Windows platform root and retains other platform defaults', () => {
    const paths = pathsWith({}, { ...NO_PLATFORM, appData: '/snapshot/roaming' })
    expect(getOpenDesignDir(paths)).toBe(isWindows ? join('/snapshot/roaming', 'Open Design') : defaultRoot)
  })

  it('discovers through the threaded snapshot and keeps an explicit factory root first', async () => {
    const base = mkdtempSync(join(tmpdir(), 'tr-open-design-paths-'))
    tempDirs.push(base)
    const snapshotRoot = join(base, 'snapshot')
    const factoryRoot = join(base, 'factory')
    for (const root of [snapshotRoot, factoryRoot]) {
      const run = join(root, 'runs', 'session')
      mkdirSync(run, { recursive: true })
      writeFileSync(join(run, 'events.jsonl'), '')
    }
    const paths = pathsWith({ WATCHTOWER_OPEN_DESIGN_DIR: snapshotRoot }, NO_PLATFORM)
    await expect(discoverProviderSessions(createOpenDesignProvider(undefined, paths))).resolves.toEqual([
      { path: join(snapshotRoot, 'runs', 'session', 'events.jsonl'), project: 'snapshot', provider: 'open-design' },
    ])
    await expect(discoverProviderSessions(createOpenDesignProvider(factoryRoot, paths))).resolves.toEqual([
      { path: join(factoryRoot, 'runs', 'session', 'events.jsonl'), project: 'factory', provider: 'open-design' },
    ])
  })
})

describe('createOpenCodeProvider (OPENCODE_DB_PREFIX seam, || default)', () => {
  it('the default prefix selects only the opencode DB', async () => {
    const dir = makeFixtureDataDir()
    const provider = createOpenCodeProvider(dir, pathsWith({}, NO_PLATFORM))
    await expect(discoveredSessions(provider)).resolves.toEqual(['ses-opencode'])
  })

  it('a threaded prefix selects the fork DB instead', async () => {
    const dir = makeFixtureDataDir()
    const provider = createOpenCodeProvider(dir, pathsWith({ OPENCODE_DB_PREFIX: 'mimocode' }, NO_PLATFORM))
    await expect(discoveredSessions(provider)).resolves.toEqual(['ses-mimocode'])
  })

  it('a defined-empty prefix falls back to opencode instead of sweeping every *.db', async () => {
    // `''` must not become the prefix, or `startsWith('')` would match both databases.
    const dir = makeFixtureDataDir()
    const provider = createOpenCodeProvider(dir, pathsWith({ OPENCODE_DB_PREFIX: '' }, NO_PLATFORM))
    await expect(discoveredSessions(provider)).resolves.toEqual(['ses-opencode'])
  })

  it('unthreaded selects exactly what the ambient OPENCODE_DB_PREFIX selected', async () => {
    const dir = makeFixtureDataDir()
    await expect(discoveredSessions(createOpenCodeProvider(dir))).resolves.toEqual(
      expectedForPrefix(process.env['OPENCODE_DB_PREFIX'] || 'opencode'),
    )
  })

  it('the explicit dataDir seam still wins over a threaded prefix', async () => {
    const dir = makeFixtureDataDir()
    const provider = createOpenCodeProvider(dir, pathsWith({ OPENCODE_DB_PREFIX: 'mimocode' }, NO_PLATFORM))
    await expect(discoveredSessions(provider)).resolves.toEqual(expectedForPrefix('mimocode'))
  })
})

describe('getRegistryPath (CRUSH_GLOBAL_DATA / LOCALAPPDATA / XDG_DATA_HOME seams)', () => {
  it('threaded override wins over both platform roots', () => {
    const paths = pathsWith(
      { CRUSH_GLOBAL_DATA: '/crush/global' },
      { ...NO_PLATFORM, localAppData: '/local', xdgDataHome: '/xdg/data' },
    )
    expect(getRegistryPath(paths)).toBe(join('/crush/global', 'projects.json'))
  })

  it('a defined-empty override is falsy and falls through to the platform branch', () => {
    const paths = pathsWith(
      { CRUSH_GLOBAL_DATA: '' },
      { ...NO_PLATFORM, localAppData: '/local', xdgDataHome: '/xdg/data' },
    )
    expect(getRegistryPath(paths)).toBe(platformBranch('/local', '/xdg/data'))
  })

  it.skipIf(!isWindows)('a threaded LOCALAPPDATA root is honored on win32', () => {
    const paths = pathsWith({}, { ...NO_PLATFORM, localAppData: '/local' })
    expect(getRegistryPath(paths)).toBe(join('/local', 'crush', 'projects.json'))
  })

  it.skipIf(isWindows)('a threaded XDG_DATA_HOME root is honored off win32', () => {
    const paths = pathsWith({}, { ...NO_PLATFORM, xdgDataHome: '/xdg/data' })
    expect(getRegistryPath(paths)).toBe(join('/xdg/data', 'crush', 'projects.json'))
  })

  it('null platform roots fall back to the homedir defaults (null parity with unset)', () => {
    expect(getRegistryPath(pathsWith({}, NO_PLATFORM))).toBe(platformBranch(null, null))
  })

  it('a defined-empty platform root still joins as a relative path (?? parity, never nulled)', () => {
    const emptyBoth = getRegistryPath(pathsWith({}, { ...NO_PLATFORM, localAppData: '', xdgDataHome: '' }))
    expect(emptyBoth).toBe(join('', 'crush', 'projects.json'))
  })

  it('the ambient record resolves exactly what the three process.env reads resolved', () => {
    const explicit = process.env['CRUSH_GLOBAL_DATA']
    const expected = explicit
      ? join(explicit, 'projects.json')
      : platformBranch(process.env['LOCALAPPDATA'] ?? null, process.env['XDG_DATA_HOME'] ?? null)
    expect(getRegistryPath(ambientAppPaths())).toBe(expected)
  })

  it('the module singleton and factory still construct with no argument', () => {
    expect(crush.name).toBe('crush')
    expect(createCrushProvider().name).toBe('crush')
    expect(createCrushProvider(pathsWith({ CRUSH_GLOBAL_DATA: '/crush/global' }, NO_PLATFORM)).name).toBe('crush')
  })

  it('discovery on a missing registry resolves [] instead of throwing', async () => {
    const provider = createCrushProvider(pathsWith({ CRUSH_GLOBAL_DATA: '/definitely/missing/tr-crush' }, NO_PLATFORM))
    await expect(discoverProviderSessions(provider)).resolves.toEqual([])
  })
})
