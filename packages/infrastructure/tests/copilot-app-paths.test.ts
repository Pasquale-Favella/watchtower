import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { homedir, platform as osPlatform, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { describe, expect, it } from 'vitest'

import type { AppPaths, PlatformPaths, ProviderOverrides } from '../src/config/environment.js'
import {
  copilot,
  createCopilotProvider,
  getAgentTracesDbPath,
  getCopilotSessionStateDir,
  getJetBrainsCopilotRoot,
} from '../src/provider-adapters/copilot.js'
import { discoverProviderSessions } from './fixtures/provider-effects.js'
import { ambientAppPaths } from './support/app-config.js'

const NO_PLATFORM: PlatformPaths = {
  appData: null,
  localAppData: null,
  xdgConfigHome: null,
  xdgDataHome: null,
}

function pathsOf(overrides: ProviderOverrides = {}, platform: PlatformPaths = ambientAppPaths().platform): AppPaths {
  return { ...ambientAppPaths(), overrides, platform }
}

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

describe('getCopilotSessionStateDir (WATCHTOWER_COPILOT_SESSION_STATE_DIR seam)', () => {
  it('the override argument wins over the snapshot', () => {
    expect(
      getCopilotSessionStateDir('/arg/session-state', pathsOf({ WATCHTOWER_COPILOT_SESSION_STATE_DIR: '/snap/state' })),
    ).toBe('/arg/session-state')
  })

  it('honors the snapshot value when no override is given', () => {
    expect(getCopilotSessionStateDir(undefined, pathsOf({ WATCHTOWER_COPILOT_SESSION_STATE_DIR: '/snap/state' }))).toBe(
      '/snap/state',
    )
  })

  it('the ambient record equals the old process.env read', () => {
    expect(getCopilotSessionStateDir(undefined, ambientAppPaths())).toBe(
      process.env['WATCHTOWER_COPILOT_SESSION_STATE_DIR'] ?? join(homedir(), '.copilot', 'session-state'),
    )
    expect(getCopilotSessionStateDir('/arg/state', ambientAppPaths())).toBe('/arg/state')
  })

  it('null/unset falls back to the homedir default; "" stays a value (?? parity, no || skip)', () => {
    expect(getCopilotSessionStateDir(undefined, pathsOf())).toBe(join(homedir(), '.copilot', 'session-state'))
    // An empty override is used verbatim here, unlike in the claude readers.
    expect(getCopilotSessionStateDir(undefined, pathsOf({ WATCHTOWER_COPILOT_SESSION_STATE_DIR: '' }))).toBe('')
  })
})

describe('getAgentTracesDbPath (WATCHTOWER_COPILOT_OTEL_DB + APPDATA seams)', () => {
  it('honors the snapshot override when the file exists (the seam’s own existsSync gate)', () => {
    const dir = makeTempDir('tr-copilot-otel-')
    const db = join(dir, 'agent-traces.db')
    writeFileSync(db, '')
    expect(getAgentTracesDbPath(pathsOf({ WATCHTOWER_COPILOT_OTEL_DB: db }))).toBe(db)
  })

  it('a snapshot override pointing at a missing file returns null, as before', () => {
    const dir = makeTempDir('tr-copilot-otel-missing-')
    expect(getAgentTracesDbPath(pathsOf({ WATCHTOWER_COPILOT_OTEL_DB: join(dir, 'nope.db') }))).toBeNull()
  })

  it('an empty override is falsy exactly like an absent one — it falls through to the search', () => {
    const plat = NO_PLATFORM
    expect(getAgentTracesDbPath(pathsOf({ WATCHTOWER_COPILOT_OTEL_DB: '' }, plat))).toEqual(
      getAgentTracesDbPath(pathsOf({}, plat)),
    )
  })

  it('the ambient record resolves the pre-migration process.env read', () => {
    if (process.env['WATCHTOWER_COPILOT_OTEL_DB'] === undefined) {
      const found = getAgentTracesDbPath(ambientAppPaths())
      expect(found === null || found.endsWith('agent-traces.db')).toBe(true)
    }
  })

  it.skipIf(osPlatform() !== 'win32')(
    'APPDATA: the snapshot root is the root, and "" never becomes the homedir default',
    () => {
      // A real candidate under a temp APPDATA root, so the result does not depend on the installed VS Code.
      const dir = makeTempDir('tr-copilot-appdata-')
      const candidate = join(dir, 'Code', 'User', 'globalStorage', 'github.copilot-chat', 'agent-traces.db')
      mkdirSync(dirname(candidate), { recursive: true })
      writeFileSync(candidate, '')

      expect(getAgentTracesDbPath(pathsOf({}, { ...NO_PLATFORM, appData: dir }))).toBe(candidate)

      const unset = getAgentTracesDbPath(pathsOf({}, NO_PLATFORM))
      expect(unset === null || unset.startsWith(join(homedir(), 'AppData', 'Roaming'))).toBe(true)
      expect(unset).not.toBe(candidate)

      // `''` is a real value: it joins relative and never becomes the homedir default.
      expect(getAgentTracesDbPath(pathsOf({}, { ...NO_PLATFORM, appData: '' }))).not.toBe(candidate)
    },
  )
})

describe('getJetBrainsCopilotRoot (WATCHTOWER_COPILOT_JETBRAINS_DIR + XDG_CONFIG_HOME + LOCALAPPDATA seams)', () => {
  it('the override argument wins over the snapshot', () => {
    expect(getJetBrainsCopilotRoot('/arg/jetbrains', pathsOf({ WATCHTOWER_COPILOT_JETBRAINS_DIR: '/snap/jb' }))).toBe(
      '/arg/jetbrains',
    )
  })

  it('honors the snapshot value when no override is given', () => {
    expect(getJetBrainsCopilotRoot(undefined, pathsOf({ WATCHTOWER_COPILOT_JETBRAINS_DIR: '/snap/jb' }))).toBe(
      '/snap/jb',
    )
  })

  it('an empty snapshot override is falsy and falls through, exactly like an absent one', () => {
    const plat = NO_PLATFORM
    expect(getJetBrainsCopilotRoot(undefined, pathsOf({ WATCHTOWER_COPILOT_JETBRAINS_DIR: '' }, plat))).toBe(
      getJetBrainsCopilotRoot(undefined, pathsOf({}, plat)),
    )
  })

  it('the ambient record equals the old process.env read', () => {
    const ambient = process.env['WATCHTOWER_COPILOT_JETBRAINS_DIR']
    if (ambient) expect(getJetBrainsCopilotRoot(undefined, ambientAppPaths())).toBe(ambient)
  })

  it('an absolute XDG_CONFIG_HOME wins, and "" / relative values are still rejected', () => {
    const xdg = makeTempDir('tr-copilot-xdg-')
    expect(getJetBrainsCopilotRoot(undefined, pathsOf({}, { ...NO_PLATFORM, xdgConfigHome: xdg }))).toBe(
      join(xdg, 'github-copilot'),
    )
    // This reader rejects empty and relative XDG values, unlike the other readers.
    const fallback = getJetBrainsCopilotRoot(undefined, pathsOf({}, NO_PLATFORM))
    expect(getJetBrainsCopilotRoot(undefined, pathsOf({}, { ...NO_PLATFORM, xdgConfigHome: '' }))).toBe(fallback)
    expect(
      getJetBrainsCopilotRoot(undefined, pathsOf({}, { ...NO_PLATFORM, xdgConfigHome: join('relative', 'xdg') })),
    ).toBe(fallback)
  })

  it.skipIf(osPlatform() !== 'win32')('LOCALAPPDATA: the snapshot root is used, null falls back to homedir', () => {
    const local = makeTempDir('tr-copilot-localappdata-')
    expect(getJetBrainsCopilotRoot(undefined, pathsOf({}, { ...NO_PLATFORM, localAppData: local }))).toBe(
      join(local, 'github-copilot'),
    )
    expect(getJetBrainsCopilotRoot(undefined, pathsOf({}, NO_PLATFORM))).toBe(
      join(join(homedir(), 'AppData', 'Local'), 'github-copilot'),
    )
    // `''` joins relative rather than falling back.
    expect(getJetBrainsCopilotRoot(undefined, pathsOf({}, { ...NO_PLATFORM, localAppData: '' }))).toBe(
      join('', 'github-copilot'),
    )
  })
})

describe('createCopilotProvider (WS / GLOBAL storage + DISABLE_OTEL seams)', () => {
  /** One empty `.jsonl` each: discovery keys on the paths alone. */
  function storageFixture(prefix: string): { ws: string; global: string; wsSource: string; globalSource: string } {
    const root = makeTempDir(prefix)
    const ws = join(root, 'ws')
    const global = join(root, 'global')
    mkdirSync(join(ws, 'hash', 'chatSessions'), { recursive: true })
    mkdirSync(join(global, 'emptyWindowChatSessions'), { recursive: true })
    const wsSource = join(ws, 'hash', 'chatSessions', 'session.jsonl')
    const globalSource = join(global, 'emptyWindowChatSessions', 'session.jsonl')
    writeFileSync(wsSource, '')
    writeFileSync(globalSource, '')
    return { ws, global, wsSource, globalSource }
  }

  function providerFor(paths: AppPaths, root: string) {
    // The override arguments stay empty dirs so the snapshot decides the ws and global roots.
    const jsonl = join(root, 'session-state')
    const jetbrains = join(root, 'jetbrains')
    mkdirSync(jsonl, { recursive: true })
    mkdirSync(jetbrains, { recursive: true })
    return createCopilotProvider(jsonl, undefined, undefined, jetbrains, paths)
  }

  it('the snapshot WS and GLOBAL storage dirs are the roots discovery walks', async () => {
    const root = makeTempDir('tr-copilot-provider-')
    const { ws, global, wsSource, globalSource } = storageFixture('tr-copilot-provider-')
    const paths = pathsOf({
      WATCHTOWER_COPILOT_WS_STORAGE_DIR: ws,
      WATCHTOWER_COPILOT_GLOBAL_STORAGE_DIR: global,
      WATCHTOWER_COPILOT_DISABLE_OTEL: '1',
    })
    const sources = await discoverProviderSessions(providerFor(paths, root))
    expect(sources.map(source => source.path).sort()).toEqual([wsSource, globalSource].sort())
    expect(sources.every(source => 'sourceType' in source && source.sourceType === 'chatsession')).toBe(true)
  })

  it('DISABLE_OTEL is a `=== "1"` comparison on the snapshot value, not a presence check', async () => {
    const root = makeTempDir('tr-copilot-otel-flag-')
    // `discoverOtelSessions` only stats the file, so an empty one makes the OTel source win.
    const db = join(root, 'agent-traces.db')
    writeFileSync(db, '')

    const enabled = await discoverProviderSessions(providerFor(pathsOf({ WATCHTOWER_COPILOT_OTEL_DB: db }), root))
    expect(enabled.map(source => ('sourceType' in source ? source.sourceType : undefined))).toEqual(['otel'])
    expect(enabled[0]?.path).toBe(db)

    // Only `'1'` disables OTel.
    for (const value of ['0', '', 'true']) {
      const sources = await discoverProviderSessions(
        providerFor(pathsOf({ WATCHTOWER_COPILOT_OTEL_DB: db, WATCHTOWER_COPILOT_DISABLE_OTEL: value }), root),
      )
      expect(sources.map(source => ('sourceType' in source ? source.sourceType : undefined))).toEqual(['otel'])
    }

    const { ws, wsSource } = storageFixture('tr-copilot-otel-flag-off-')
    const disabled = await discoverProviderSessions(
      providerFor(
        pathsOf({
          WATCHTOWER_COPILOT_OTEL_DB: db,
          WATCHTOWER_COPILOT_DISABLE_OTEL: '1',
          WATCHTOWER_COPILOT_WS_STORAGE_DIR: ws,
        }),
        root,
      ),
    )
    expect(disabled.map(source => ('sourceType' in source ? source.sourceType : undefined))).toEqual(['chatsession'])
    expect(disabled.map(source => source.path)).toEqual([wsSource])
  })

  it('the override ARGUMENTS still beat the snapshot', async () => {
    const root = makeTempDir('tr-copilot-arg-wins-')
    const { ws, wsSource } = storageFixture('tr-copilot-arg-wins-fx-')
    const paths = pathsOf({
      WATCHTOWER_COPILOT_WS_STORAGE_DIR: ws,
      WATCHTOWER_COPILOT_DISABLE_OTEL: '1',
    })
    // The argument wins over the snapshot, so the fixture is never walked.
    const argWs = join(root, 'arg-ws')
    mkdirSync(argWs, { recursive: true })
    const sources = await discoverProviderSessions(
      createCopilotProvider(
        join(root, 'session-state'),
        argWs,
        join(root, 'arg-global'),
        join(root, 'jetbrains'),
        paths,
      ),
    )
    expect(sources).toEqual([])
    expect(sources.map(source => source.path)).not.toContain(wsSource)
  })

  it('the module-level singleton is still built with zero arguments', () => {
    expect(copilot.name).toBe('copilot')
    expect(copilot.durableSources).toBe(true)
    expect(copilot.discoverSessionsEffect).toBeTypeOf('function')
  })
})
