import { mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter as pathDelimiter, isAbsolute, join, resolve } from 'node:path'

import { Effect } from 'effect'
import { describe, expect, it } from 'vitest'

import type { AppConfig } from '../src/config/app-config.js'
import type { AppPaths, PlatformPaths, ProviderOverrides } from '../src/config/environment.js'
import { claude, getClaudeConfigDirsEffect, getDesktopSessionsDirs } from '../src/provider-adapters/claude.js'
import { ambientAppConfig, ambientAppPaths } from './support/app-config.js'

const NO_PLATFORM: PlatformPaths = {
  appData: null,
  localAppData: null,
  xdgConfigHome: null,
  xdgDataHome: null,
}

function pathsOf(overrides: ProviderOverrides = {}, platform: PlatformPaths = ambientAppPaths().platform): AppPaths {
  return { ...ambientAppPaths(), overrides, platform }
}

function run<A, E>(effect: Effect.Effect<A, E, AppConfig>): Promise<A> {
  return Effect.runPromise(effect.pipe(Effect.provide(ambientAppConfig)))
}

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

describe('getClaudeConfigDirs (CLAUDE_CONFIG_DIRS + CLAUDE_CONFIG_DIR seams)', () => {
  it('honors the snapshot list: split on the platform delimiter, trim, resolve, dedupe', async () => {
    const first = makeTempDir('tr-claude-a-')
    const second = makeTempDir('tr-claude-b-')
    const value = [` ${first} `, '', second, first].join(pathDelimiter)
    // The blank entry, the repeat and the surrounding spaces are all dropped.
    await expect(run(getClaudeConfigDirsEffect(undefined, pathsOf({ CLAUDE_CONFIG_DIRS: value })))).resolves.toEqual([
      resolve(first),
      resolve(second),
    ])
  })

  it('CLAUDE_CONFIG_DIRS still wins over CLAUDE_CONFIG_DIR (unchanged precedence)', async () => {
    const multi = makeTempDir('tr-claude-multi-')
    const single = makeTempDir('tr-claude-single-')
    await expect(
      run(getClaudeConfigDirsEffect(undefined, pathsOf({ CLAUDE_CONFIG_DIRS: multi, CLAUDE_CONFIG_DIR: single }))),
    ).resolves.toEqual([resolve(multi)])
  })

  it('honors the snapshot single dir when the list var is absent', async () => {
    const single = makeTempDir('tr-claude-single-')
    await expect(run(getClaudeConfigDirsEffect(undefined, pathsOf({ CLAUDE_CONFIG_DIR: single })))).resolves.toEqual([
      resolve(single),
    ])
  })

  it('an empty snapshot value is still skipped, exactly like an unset env var', async () => {
    // The snapshot reports `''` verbatim; the reader must skip it so the other variable decides.
    const multi = makeTempDir('tr-claude-multi-')
    await expect(
      run(getClaudeConfigDirsEffect(undefined, pathsOf({ CLAUDE_CONFIG_DIRS: '', CLAUDE_CONFIG_DIR: multi }))),
    ).resolves.toEqual([resolve(multi)])

    const single = makeTempDir('tr-claude-single-')
    await expect(
      run(getClaudeConfigDirsEffect(undefined, pathsOf({ CLAUDE_CONFIG_DIRS: single, CLAUDE_CONFIG_DIR: '' }))),
    ).resolves.toEqual([resolve(single)])

    const fell = await run(
      getClaudeConfigDirsEffect(undefined, pathsOf({ CLAUDE_CONFIG_DIRS: '', CLAUDE_CONFIG_DIR: '' })),
    )
    expect(fell.length).toBeGreaterThan(0)
    expect(fell).not.toContain('')
    expect(fell.every(dir => dir !== '' && isAbsolute(dir))).toBe(true)
  })

  it('unthreaded equals the old process.env read', async () => {
    await expect(run(getClaudeConfigDirsEffect())).resolves.toEqual(
      await run(getClaudeConfigDirsEffect(undefined, ambientAppPaths())),
    )
  })
})

describe('getDesktopSessionsDirs (WATCHTOWER_DESKTOP_SESSIONS_DIR + APPDATA + LOCALAPPDATA seams)', () => {
  // The seam memoizes on its inputs, so every case needs its own temp dir or a distinct value.
  it('honors the snapshot override and still resolves it like the override always did', () => {
    const dir = makeTempDir('tr-claude-desktop-')
    expect(getDesktopSessionsDirs(pathsOf({ WATCHTOWER_DESKTOP_SESSIONS_DIR: dir }))).toEqual([resolve(dir)])
  })

  it('an empty override is falsy and falls through, exactly like an absent one', () => {
    const local = makeTempDir('tr-claude-desktop-local-')
    const platform: PlatformPaths = { ...NO_PLATFORM, localAppData: local }
    expect(getDesktopSessionsDirs(pathsOf({ WATCHTOWER_DESKTOP_SESSIONS_DIR: '' }, platform))).toEqual(
      getDesktopSessionsDirs(pathsOf({}, platform)),
    )
  })

  it('a whitespace-only APPDATA is trimmed to the homedir default, never used verbatim', () => {
    // Compares two entries with different cache keys, so the fallback is really computed twice.
    const local = makeTempDir('tr-claude-desktop-ws-')
    const whitespace = getDesktopSessionsDirs(pathsOf({}, { ...NO_PLATFORM, appData: '  ', localAppData: local }))
    expect(whitespace).toEqual(getDesktopSessionsDirs(pathsOf({}, { ...NO_PLATFORM, localAppData: local })))
    expect(whitespace.every(dir => !dir.includes('  '))).toBe(true)
  })

  it('unthreaded equals the ambient read, and the override value is the env one', () => {
    const ambient = process.env['WATCHTOWER_DESKTOP_SESSIONS_DIR']
    if (ambient) expect(getDesktopSessionsDirs(ambientAppPaths())).toEqual([resolve(ambient)])
    expect(getDesktopSessionsDirs(ambientAppPaths())).toEqual(getDesktopSessionsDirs(ambientAppPaths()))
  })

  // LOCALAPPDATA points at an empty dir so the MSIX `Packages` scan finds nothing and the candidate list is exact.
  it.skipIf(process.platform !== 'win32')(
    'APPDATA / LOCALAPPDATA are honored, null and "" fall back per the || chain',
    () => {
      const roaming = makeTempDir('tr-claude-roaming-')
      const local = makeTempDir('tr-claude-local-')
      expect(getDesktopSessionsDirs(pathsOf({}, { ...NO_PLATFORM, appData: roaming, localAppData: local }))).toEqual([
        join(roaming, 'Claude', 'local-agent-mode-sessions'),
      ])

      expect(getDesktopSessionsDirs(pathsOf({}, { ...NO_PLATFORM, localAppData: local }))).toEqual([
        join(join(homedir(), 'AppData', 'Roaming'), 'Claude', 'local-agent-mode-sessions'),
      ])

      for (const blank of ['', '  ']) {
        expect(getDesktopSessionsDirs(pathsOf({}, { ...NO_PLATFORM, appData: blank, localAppData: local }))).toEqual([
          join(join(homedir(), 'AppData', 'Roaming'), 'Claude', 'local-agent-mode-sessions'),
        ])
      }
    },
  )

  it.skipIf(process.platform !== 'win32')(
    'the cache key keeps appData participating: two roots are two entries',
    () => {
      const first = makeTempDir('tr-claude-key-a-')
      const second = makeTempDir('tr-claude-key-b-')
      const local = makeTempDir('tr-claude-key-local-')
      expect(getDesktopSessionsDirs(pathsOf({}, { ...NO_PLATFORM, appData: first, localAppData: local }))).toEqual([
        join(first, 'Claude', 'local-agent-mode-sessions'),
      ])
      // If APPDATA were missing from the cache key, this would hit the first entry.
      expect(getDesktopSessionsDirs(pathsOf({}, { ...NO_PLATFORM, appData: second, localAppData: local }))).toEqual([
        join(second, 'Claude', 'local-agent-mode-sessions'),
      ])
    },
  )
})

describe('the module-level claude provider (zero-edit registry wiring)', () => {
  it('probeRootsEffect resolves the same dirs the unthreaded seams return', async () => {
    const dirs = await run(getClaudeConfigDirsEffect())
    const [firstDir] = dirs
    expect(firstDir).toBeDefined()
    if (!claude.probeRootsEffect) throw new Error('claude does not expose probe roots')
    const roots = await run(claude.probeRootsEffect())
    expect(roots[0]?.path).toBe(join(firstDir ?? homedir(), 'projects'))
    expect(roots.slice(dirs.length).map(root => root.label)).toEqual(
      getDesktopSessionsDirs(ambientAppPaths()).map(() => 'desktop'),
    )
  })
})
