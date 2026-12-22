import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { it as effectIt } from '@watchtower/test-support/effect'
import * as ConfigProvider from 'effect/ConfigProvider'
import * as Effect from 'effect/Effect'
import * as Redacted from 'effect/Redacted'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'

import { AppConfig, configuredCacheDir, resolveAppPaths } from '../src/config/app-config.js'
import {
  type AppPaths,
  appPathsFromEnv,
  DEFAULT_PRICING_CACHE_TTL_MS,
  defaultCacheDir,
  ENV_VAR_SOURCES,
  overrideFor,
  platformFor,
  type PlatformPaths,
  PROVIDER_ENV_KEYS,
  type ProviderOverrides,
  readAppPathsEffect,
  readProcessAppPathsEffect,
  REMAINING_DIRECT_ENV_READS,
  resolveCodexHome,
  resolveCursorCacheSuppressWrites,
  resolveGatewayKey,
  resolvePlatformPaths,
  resolvePricingCacheTtlMs,
  resolveProviderOverrides,
  resolveSnapshotEnvVar,
  SNAPSHOT_ENV_VARS,
  type SnapshotEnvVar,
} from '../src/config/environment.js'
import { type AppConfigTestValues, appConfigWithGatewayKey, appConfigWithValues } from './support/app-config.js'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

const ORIGINAL_ENV: Readonly<Record<string, string | undefined>> = {
  cacheDir: process.env['WATCHTOWER_CACHE_DIR'],
  codexHome: process.env['CODEX_HOME'],
  suppress: process.env['WATCHTOWER_SUPPRESS_CACHE_WRITES'],
  appData: process.env['APPDATA'],
  localAppData: process.env['LOCALAPPDATA'],
  xdgConfig: process.env['XDG_CONFIG_HOME'],
  xdgData: process.env['XDG_DATA_HOME'],
}

const NO_PLATFORM: PlatformPaths = {
  appData: null,
  localAppData: null,
  xdgConfigHome: null,
  xdgDataHome: null,
}

const ENV_CODEX_HOME = '/env/codex-home'

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

/** Fields the case does not pass fall back to the ambient env, as in production. */
function appPathsOf(overrides: ProviderOverrides, platform: PlatformPaths = processPaths().platform): AppPaths {
  return { ...processPaths(), overrides, platform }
}

/** Read on each call, so env vars set by a case are seen. */
function processPaths(): AppPaths {
  return appPathsFromEnv(name => process.env[name], defaultCacheDir())
}

function cacheDirOf(paths: AppPaths): Effect.Effect<string> {
  return configuredCacheDir.pipe(Effect.provide(AppConfig.layerWithPaths(paths)))
}

// Literal assignments and deletes avoid the `no-dynamic-delete` lint warning.
afterEach(() => {
  if (ORIGINAL_ENV.cacheDir === undefined) delete process.env['WATCHTOWER_CACHE_DIR']
  else process.env['WATCHTOWER_CACHE_DIR'] = ORIGINAL_ENV.cacheDir

  if (ORIGINAL_ENV.codexHome === undefined) delete process.env['CODEX_HOME']
  else process.env['CODEX_HOME'] = ORIGINAL_ENV.codexHome

  if (ORIGINAL_ENV.suppress === undefined) delete process.env['WATCHTOWER_SUPPRESS_CACHE_WRITES']
  else process.env['WATCHTOWER_SUPPRESS_CACHE_WRITES'] = ORIGINAL_ENV.suppress

  if (ORIGINAL_ENV.appData === undefined) delete process.env['APPDATA']
  else process.env['APPDATA'] = ORIGINAL_ENV.appData

  if (ORIGINAL_ENV.localAppData === undefined) delete process.env['LOCALAPPDATA']
  else process.env['LOCALAPPDATA'] = ORIGINAL_ENV.localAppData

  if (ORIGINAL_ENV.xdgConfig === undefined) delete process.env['XDG_CONFIG_HOME']
  else process.env['XDG_CONFIG_HOME'] = ORIGINAL_ENV.xdgConfig

  if (ORIGINAL_ENV.xdgData === undefined) delete process.env['XDG_DATA_HOME']
  else process.env['XDG_DATA_HOME'] = ORIGINAL_ENV.xdgData
})

describe('appPathsFromEnv / readProcessAppPathsEffect — the env-derived record', () => {
  effectIt.effect('readProcessAppPathsEffect reads the same record through Config', () =>
    Effect.gen(function* () {
      process.env['WATCHTOWER_CACHE_DIR'] = makeTempDir('tr-paths-config-')
      process.env['CODEX_HOME'] = ''
      expect(yield* readProcessAppPathsEffect(defaultCacheDir())).toEqual(processPaths())
    }),
  )

  it('derives every field from the same pure resolvers the readers use', () => {
    const dir = makeTempDir('tr-paths-fallback-')
    process.env['WATCHTOWER_CACHE_DIR'] = dir
    process.env['CODEX_HOME'] = ENV_CODEX_HOME
    process.env['WATCHTOWER_SUPPRESS_CACHE_WRITES'] = '1'
    delete process.env['APPDATA']
    delete process.env['LOCALAPPDATA']
    delete process.env['XDG_CONFIG_HOME']
    delete process.env['XDG_DATA_HOME']
    expect(processPaths()).toMatchObject({
      cacheDir: dir,
      codexHome: ENV_CODEX_HOME,
      suppressCacheWrites: true,
      platform: NO_PLATFORM,
    })
    // Asserted separately: the overrides mirror whatever this machine's env holds.
    expect(processPaths().overrides).toEqual(resolveProviderOverrides(name => process.env[name]))
  })

  it('cacheDir/codexHome resolve their homedir defaults when env is absent', () => {
    delete process.env['WATCHTOWER_CACHE_DIR']
    delete process.env['CODEX_HOME']
    delete process.env['WATCHTOWER_SUPPRESS_CACHE_WRITES']
    const paths = processPaths()
    expect(paths.cacheDir).toBe(join(homedir(), '.cache', 'watchtower'))
    expect(paths.codexHome).toBe(join(homedir(), '.codex'))
    expect(paths.suppressCacheWrites).toBe(false)
  })

  it('platform roots are read straight from process.env', () => {
    process.env['APPDATA'] = '/roaming'
    process.env['LOCALAPPDATA'] = '/local'
    process.env['XDG_CONFIG_HOME'] = '/xdg-config'
    process.env['XDG_DATA_HOME'] = '/xdg-data'
    expect(processPaths().platform).toEqual({
      appData: '/roaming',
      localAppData: '/local',
      xdgConfigHome: '/xdg-config',
      xdgDataHome: '/xdg-data',
    })
  })

  it("an untouched suppress var keeps the legacy truthiness ('0' suppresses) and codexHome its default", () => {
    process.env['WATCHTOWER_CACHE_DIR'] = makeTempDir('tr-paths-partial-')
    process.env['WATCHTOWER_SUPPRESS_CACHE_WRITES'] = '0'
    delete process.env['CODEX_HOME']
    // `'0'` is truthy, so it still suppresses.
    expect(processPaths().suppressCacheWrites).toBe(true)
    expect(processPaths().codexHome).toBe(join(homedir(), '.codex'))
  })
})

describe('configuredCacheDir (the cache dir AppConfig carries)', () => {
  effectIt.effect('default: no env var resolves the homedir path', () =>
    Effect.gen(function* () {
      delete process.env['WATCHTOWER_CACHE_DIR']
      expect(processPaths().cacheDir).toBe(join(homedir(), '.cache', 'watchtower'))
      expect(yield* cacheDirOf(processPaths())).toBe(join(homedir(), '.cache', 'watchtower'))
    }),
  )

  effectIt.effect('env is honored by the env-derived record', () =>
    Effect.gen(function* () {
      const dir = makeTempDir('tr-env-fallback-')
      process.env['WATCHTOWER_CACHE_DIR'] = dir
      expect(yield* cacheDirOf(processPaths())).toBe(dir)
    }),
  )

  effectIt.effect("precedence: AppConfig's record beats env", () =>
    Effect.gen(function* () {
      const configured = makeTempDir('tr-env-snapshot-')
      process.env['WATCHTOWER_CACHE_DIR'] = makeTempDir('tr-env-other-')
      expect(yield* cacheDirOf({ ...processPaths(), cacheDir: configured })).toBe(configured)
    }),
  )

  effectIt.effect('the configured record survives env deletion', () =>
    Effect.gen(function* () {
      const configured = makeTempDir('tr-env-survives-')
      const record = { ...processPaths(), cacheDir: configured }
      delete process.env['WATCHTOWER_CACHE_DIR']
      expect(yield* cacheDirOf(record)).toBe(configured)
    }),
  )
})

describe('gateway/TTL seams unaffected by the snapshot', () => {
  it('resolveGatewayKey keeps trim/empty semantics', () => {
    expect(resolveGatewayKey('  test-key  ', undefined)).toBe('test-key')
    expect(resolveGatewayKey('', undefined)).toBeNull()
    expect(resolveGatewayKey(undefined, 'fallback')).toBe('fallback')
    // An empty primary blocks the fallback.
    expect(resolveGatewayKey('', 'fallback')).toBeNull()
  })

  it('resolvePricingCacheTtlMs falls back to the finite default, and a positive value converts', () => {
    // Never `Infinity`: a machine first launched offline would keep the bundled price snapshot forever (ADR 0033).
    expect(resolvePricingCacheTtlMs(undefined)).toBe(DEFAULT_PRICING_CACHE_TTL_MS)
    expect(resolvePricingCacheTtlMs('nope')).toBe(DEFAULT_PRICING_CACHE_TTL_MS)
    expect(resolvePricingCacheTtlMs('-2')).toBe(DEFAULT_PRICING_CACHE_TTL_MS)
    expect(resolvePricingCacheTtlMs('0')).toBe(DEFAULT_PRICING_CACHE_TTL_MS)
    expect(resolvePricingCacheTtlMs('2')).toBe(2 * 60 * 60 * 1000)
    expect(DEFAULT_PRICING_CACHE_TTL_MS).toBeLessThan(Infinity)
  })
})

describe('resolveCursorCacheSuppressWrites (sync seam, truthiness parity)', () => {
  it('absent/empty does not suppress', () => {
    expect(resolveCursorCacheSuppressWrites(undefined)).toBe(false)
    expect(resolveCursorCacheSuppressWrites('')).toBe(false)
  })

  it('any set value suppresses (no trim — legacy `if` parity)', () => {
    expect(resolveCursorCacheSuppressWrites('1')).toBe(true)
    // '0' is truthy, so it suppresses too.
    expect(resolveCursorCacheSuppressWrites('0')).toBe(true)
    expect(resolveCursorCacheSuppressWrites('   ')).toBe(true)
  })
})

describe('resolveCodexHome (single-provider exemplar, ?? parity)', () => {
  it('falls back to the homedir default when unset', () => {
    expect(resolveCodexHome(undefined)).toBe(join(homedir(), '.codex'))
  })

  it('honors the CODEX_HOME value verbatim (no trim/empty skip)', () => {
    expect(resolveCodexHome('/custom/home')).toBe('/custom/home')
    expect(resolveCodexHome('')).toBe('')
  })

  it('explicit override wins over env', () => {
    expect(resolveCodexHome('/env/home', '/override')).toBe('/override')
    expect(resolveCodexHome(undefined, '/override')).toBe('/override')
  })
})

describe('resolveAppPaths — AppConfig.paths, or a pinned record, wins per field', () => {
  effectIt.effect("AppConfig's record beats env; a configured field never leaks env back in", () =>
    Effect.gen(function* () {
      const configured = makeTempDir('tr-paths-mixed-')
      process.env['WATCHTOWER_CACHE_DIR'] = makeTempDir('tr-paths-env-')
      process.env['CODEX_HOME'] = ENV_CODEX_HOME
      process.env['WATCHTOWER_SUPPRESS_CACHE_WRITES'] = '1'
      process.env['XDG_DATA_HOME'] = '/env/xdg-data'
      const record: AppPaths = {
        cacheDir: configured,
        codexHome: '/fake/codex-home',
        // An explicit `false` beats the truthy env value.
        suppressCacheWrites: false,
        platform: NO_PLATFORM,
        overrides: { CLAUDE_CONFIG_DIR: '/fake/claude' },
      }
      const resolved = yield* resolveAppPaths(undefined).pipe(Effect.provide(AppConfig.layerWithPaths(record)))
      expect(resolved).toEqual(record)
      expect(overrideFor(resolved, 'CLAUDE_CONFIG_DIR')).toBe('/fake/claude')
      expect(platformFor(resolved)).toEqual(NO_PLATFORM)
    }),
  )

  effectIt.effect('a pinned record replaces AppConfig.paths whole (no field bleed)', () =>
    Effect.gen(function* () {
      const configured: AppPaths = {
        ...processPaths(),
        cacheDir: makeTempDir('tr-paths-reinit-a-'),
        codexHome: '/first/home',
        suppressCacheWrites: true,
      }
      const pinned: AppPaths = { ...processPaths(), cacheDir: makeTempDir('tr-paths-reinit-b-') }
      const resolved = yield* resolveAppPaths(pinned).pipe(Effect.provide(AppConfig.layerWithPaths(configured)))
      expect(resolved).toBe(pinned)
      expect(resolved.codexHome).not.toBe('/first/home')
    }),
  )
})

describe('resolvePlatformPaths (pure, injected reader)', () => {
  it('reads the four platform roots from the injected reader', () => {
    const env: Record<string, string> = {
      APPDATA: '/roaming',
      LOCALAPPDATA: '/local',
      XDG_CONFIG_HOME: '/xdg-config',
      XDG_DATA_HOME: '/xdg-data',
    }
    const read = (name: string): string | undefined => env[name]
    expect(resolvePlatformPaths(read)).toEqual({
      appData: '/roaming',
      localAppData: '/local',
      xdgConfigHome: '/xdg-config',
      xdgDataHome: '/xdg-data',
    })
  })

  it('absent roots normalize to null; each name is read exactly once', () => {
    const seen: string[] = []
    const read = (name: string): string | undefined => {
      seen.push(name)
      return undefined
    }
    expect(resolvePlatformPaths(read)).toEqual(NO_PLATFORM)
    expect(seen.sort()).toEqual(['APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME'])
  })

  it('empty strings pass through verbatim, NOT normalized to null (?? parity)', () => {
    // `''` is a real value to readers that use `??`, so the resolver reports it and each reader normalizes.
    const env: Record<string, string> = {
      APPDATA: '',
      LOCALAPPDATA: '',
      XDG_CONFIG_HOME: '',
      XDG_DATA_HOME: '',
    }
    const read = (name: string): string | undefined => env[name]
    expect(resolvePlatformPaths(read)).toEqual({
      appData: '',
      localAppData: '',
      xdgConfigHome: '',
      xdgDataHome: '',
    })
  })

  it('a partial injected reader leaves the names it does not know as null', () => {
    const read = (name: string): string | undefined => (name === 'XDG_DATA_HOME' ? '/only-this' : undefined)
    expect(resolvePlatformPaths(read)).toEqual({ ...NO_PLATFORM, xdgDataHome: '/only-this' })
  })
})

describe('resolveProviderOverrides + overrideFor/platformFor (rollout step 1)', () => {
  it('reads exactly the listed keys, once each, and drops only undefined', () => {
    const seen: string[] = []
    const env: Record<string, string> = {
      CLAUDE_CONFIG_DIRS: '/a:/b',
      // The readers disagree on `''` (`??` keeps it, `||` drops it), so it is reported as is.
      WATCHTOWER_COPILOT_OTEL_DB: '',
      OPENCODE_DB_PREFIX: 'opencode',
    }
    const read = (name: string): string | undefined => {
      seen.push(name)
      return env[name]
    }
    expect(resolveProviderOverrides(read)).toEqual({
      CLAUDE_CONFIG_DIRS: '/a:/b',
      OPENCODE_DB_PREFIX: 'opencode',
      WATCHTOWER_COPILOT_OTEL_DB: '',
    })
    expect(seen.sort()).toEqual([...PROVIDER_ENV_KEYS].sort())
    expect(seen).toHaveLength(PROVIDER_ENV_KEYS.length)
  })

  it('an empty injected reader yields an empty record (nothing invented)', () => {
    expect(resolveProviderOverrides(() => undefined)).toEqual({})
  })

  it('the key list is sorted and unique, so it stays reviewable', () => {
    expect([...PROVIDER_ENV_KEYS]).toEqual([...PROVIDER_ENV_KEYS].slice().sort())
    expect(new Set(PROVIDER_ENV_KEYS).size).toBe(PROVIDER_ENV_KEYS.length)
  })

  it('overrideFor reads the record it is given; the env-derived record carries the ambient env', () => {
    const threaded = appPathsOf({ CLAUDE_CONFIG_DIR: '/threaded' })
    expect(overrideFor(threaded, 'CLAUDE_CONFIG_DIR')).toBe('/threaded')
    // A threaded record replaces the overrides map: a key it does not carry is `undefined`, never the ambient value.
    process.env['CRUSH_GLOBAL_DATA'] = '/ambient/crush'
    try {
      expect(overrideFor(threaded, 'CRUSH_GLOBAL_DATA')).toBeUndefined()
      expect(overrideFor(processPaths(), 'CRUSH_GLOBAL_DATA')).toBe('/ambient/crush')
      expect(overrideFor(processPaths(), 'CLAUDE_CONFIG_DIR')).toBe(process.env['CLAUDE_CONFIG_DIR'])
    } finally {
      delete process.env['CRUSH_GLOBAL_DATA']
    }
  })

  it('platformFor reads the record it is given; the env-derived record carries the ambient env', () => {
    expect(platformFor(appPathsOf({}, NO_PLATFORM))).toEqual(NO_PLATFORM)
    process.env['XDG_DATA_HOME'] = '/ambient/xdg-data'
    expect(platformFor(processPaths()).xdgDataHome).toBe('/ambient/xdg-data')
  })

  it('the fingerprint-only vars are registered, so the union covers what seams read', () => {
    for (const key of [
      'CODEWHALE_HOME',
      'FACTORY_DIR',
      'GROK_HOME',
      'HERMES_HOME',
      'KIMI_CODE_HOME',
      'KIMI_SHARE_DIR',
      'KIRO_HOME',
      'LINGTAI_HOME',
      'LINGTAI_TUI_GLOBAL_DIR',
      'LINGTAI_TUI_HOME',
      'QWEN_DATA_DIR',
      'QUICKWORK_HOME',
      'WARP_DB_PATH',
      'VIBE_HOME',
      'ZS_DATA_DIR',
    ] as const) {
      expect(PROVIDER_ENV_KEYS).toContain(key)
      expect(ENV_VAR_SOURCES[key]).toEqual({ kind: 'override' })
    }
  })

  it('providers do not read process.env directly', () => {
    expect(REMAINING_DIRECT_ENV_READS).toEqual({})
    const providerDir = join(repoRoot, 'src', 'provider-adapters')
    for (const name of readdirSync(providerDir).filter(name => name.endsWith('.ts'))) {
      const source = ts.createSourceFile(name, readFileSync(join(providerDir, name), 'utf8'), ts.ScriptTarget.Latest)
      const reads: string[] = []
      function visit(node: ts.Node): void {
        if (
          (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'process'
        ) {
          const isEnvironmentRead = ts.isPropertyAccessExpression(node)
            ? node.name.text === 'env'
            : node.argumentExpression !== undefined &&
              ts.isStringLiteral(node.argumentExpression) &&
              node.argumentExpression.text === 'env'
          if (isEnvironmentRead) reads.push(node.getText(source))
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
      expect(reads, `providers/${name} must use Config or the AppPaths seam`).toEqual([])
    }
  })

  it('captures full AppPaths through Effect Config and keeps raw empty values', async () => {
    const paths = await Effect.runPromise(
      readAppPathsEffect('/default/cache').pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnvRecord(
            {
              WATCHTOWER_CACHE_DIR: '',
              CODEX_HOME: '',
              WATCHTOWER_SUPPRESS_CACHE_WRITES: '',
              APPDATA: '',
              LOCALAPPDATA: '/local',
              XDG_CONFIG_HOME: '/xdg/config',
              XDG_DATA_HOME: '/xdg/data',
              FACTORY_DIR: '',
              GROK_HOME: '',
              HERMES_HOME: '/hermes',
              KIMI_CODE_HOME: '/kimi',
              KIMI_SHARE_DIR: '/kimi/share',
              KIRO_HOME: '/kiro',
              LINGTAI_HOME: '/lingtai',
              LINGTAI_TUI_GLOBAL_DIR: '/lingtai/global',
              LINGTAI_TUI_HOME: '/lingtai/legacy',
              QUICKWORK_HOME: '/quickwork',
              QWEN_DATA_DIR: '/qwen',
              VIBE_HOME: '/vibe',
              ZS_DATA_DIR: '/zerostack',
            },
            { preserveEmptyStrings: true },
          ),
        ),
      ),
    )

    expect(paths).toEqual({
      cacheDir: '',
      codexHome: '',
      suppressCacheWrites: false,
      platform: {
        appData: '',
        localAppData: '/local',
        xdgConfigHome: '/xdg/config',
        xdgDataHome: '/xdg/data',
      },
      overrides: {
        FACTORY_DIR: '',
        GROK_HOME: '',
        HERMES_HOME: '/hermes',
        KIMI_CODE_HOME: '/kimi',
        KIMI_SHARE_DIR: '/kimi/share',
        KIRO_HOME: '/kiro',
        LINGTAI_HOME: '/lingtai',
        LINGTAI_TUI_GLOBAL_DIR: '/lingtai/global',
        LINGTAI_TUI_HOME: '/lingtai/legacy',
        QUICKWORK_HOME: '/quickwork',
        QWEN_DATA_DIR: '/qwen',
        VIBE_HOME: '/vibe',
        ZS_DATA_DIR: '/zerostack',
      },
    })
  })
})

describe('ENV_VAR_SOURCES + resolveSnapshotEnvVar (which source answers a name)', () => {
  /** Answers come from the planted fields, so no case depends on what the host exports. */
  function recordOf(fields: Partial<AppPaths> = {}): AppPaths {
    return { ...processPaths(), ...fields }
  }

  it('the inventory is sorted, unique, and holds a row per registered key', () => {
    expect([...SNAPSHOT_ENV_VARS]).toEqual([...SNAPSHOT_ENV_VARS].slice().sort())
    expect(new Set(SNAPSHOT_ENV_VARS).size).toBe(SNAPSHOT_ENV_VARS.length)
    for (const key of PROVIDER_ENV_KEYS) expect(ENV_VAR_SOURCES[key]).toEqual({ kind: 'override' })
  })

  it('the three groups are disjoint: a name answers from exactly one source', () => {
    const overrideNames = SNAPSHOT_ENV_VARS.filter(name => ENV_VAR_SOURCES[name].kind === 'override')
    const platformNames = SNAPSHOT_ENV_VARS.filter(name => ENV_VAR_SOURCES[name].kind === 'platform')
    const fieldNames = SNAPSHOT_ENV_VARS.filter(name => ENV_VAR_SOURCES[name].kind === 'field')
    expect(overrideNames.slice().sort()).toEqual([...PROVIDER_ENV_KEYS].sort())
    expect(platformNames.slice().sort()).toEqual(['APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME'].sort())
    expect(fieldNames.slice().sort()).toEqual(['CODEX_HOME', 'WATCHTOWER_CACHE_DIR'])
    expect(new Set([...platformNames, ...fieldNames]).size).toBe(platformNames.length + fieldNames.length)
  })

  it('an override-shaped name answers from `overrides`, verbatim', () => {
    const record = recordOf({ overrides: { CLAUDE_CONFIG_DIR: '/threaded/claude', COLUMNS: '' } })
    expect(resolveSnapshotEnvVar('CLAUDE_CONFIG_DIR', record)).toBe('/threaded/claude')
    expect(resolveSnapshotEnvVar('COLUMNS', record)).toBe('')
    // Not carried by the record, so `undefined` even if the ambient env has it.
    expect(resolveSnapshotEnvVar('WATCHTOWER_VERBOSE', record)).toBeUndefined()
  })

  it('a platform-shaped name answers from `platform`, with null meaning unset', () => {
    const record = recordOf({ platform: { ...NO_PLATFORM, xdgDataHome: '/threaded/xdg-data' } })
    expect(resolveSnapshotEnvVar('XDG_DATA_HOME', record)).toBe('/threaded/xdg-data')
    // Only `null` means unset; it is reported as `undefined`, not `''`.
    expect(resolveSnapshotEnvVar('XDG_CONFIG_HOME', record)).toBeUndefined()
    expect(resolveSnapshotEnvVar('APPDATA', recordOf({ platform: { ...NO_PLATFORM, appData: '' } }))).toBe('')
  })

  it('a field-shaped name answers from the RESOLVED field, not the raw var', () => {
    // Consumers read the resolved field, so a threaded `cacheDir` or `codexHome` must move the answer without any
    // env var.
    const record = recordOf({ cacheDir: '/threaded/cache', codexHome: '/threaded/codex' })
    expect(resolveSnapshotEnvVar('WATCHTOWER_CACHE_DIR', record)).toBe('/threaded/cache')
    expect(resolveSnapshotEnvVar('CODEX_HOME', record)).toBe('/threaded/codex')
    const defaulted = recordOf({ codexHome: join(homedir(), '.codex') })
    expect(resolveSnapshotEnvVar('CODEX_HOME', defaulted)).toBe(join(homedir(), '.codex'))
  })

  it('each platform/field var maps to the field its own seam reads', () => {
    const expected: Readonly<Record<string, { kind: string; field: string }>> = {
      APPDATA: { kind: 'platform', field: 'appData' },
      LOCALAPPDATA: { kind: 'platform', field: 'localAppData' },
      XDG_CONFIG_HOME: { kind: 'platform', field: 'xdgConfigHome' },
      XDG_DATA_HOME: { kind: 'platform', field: 'xdgDataHome' },
      CODEX_HOME: { kind: 'field', field: 'codexHome' },
      WATCHTOWER_CACHE_DIR: { kind: 'field', field: 'cacheDir' },
    }
    for (const [name, source] of Object.entries(expected)) {
      expect(ENV_VAR_SOURCES[name as SnapshotEnvVar], name).toEqual(source)
    }
  })

  it('a threaded record answers with no ambient env at all (the seam reads the record)', () => {
    // Every inventory name resolves from this planted record, so an ambient value cannot leak in.
    const planted: AppPaths = {
      cacheDir: '/p/cacheDir',
      codexHome: '/p/codexHome',
      suppressCacheWrites: true,
      platform: {
        appData: '/p/appData',
        localAppData: '/p/localAppData',
        xdgConfigHome: '/p/xdgConfigHome',
        xdgDataHome: '/p/xdgDataHome',
      },
      overrides: Object.fromEntries(PROVIDER_ENV_KEYS.map(key => [key, `/p/${key}`])) as ProviderOverrides,
    }
    for (const name of SNAPSHOT_ENV_VARS) {
      const source = ENV_VAR_SOURCES[name]
      const expected = source.kind === 'override' ? `/p/${name}` : `/p/${source.field}`
      expect(resolveSnapshotEnvVar(name, planted), name).toBe(expected)
    }
  })

  it('an unregistered name falls through to the override map rather than throwing', () => {
    // Reachable only through a cast. `undefined` is better than a throw in the middle of a scan.
    const record = recordOf({ overrides: {} })
    expect(resolveSnapshotEnvVar('TOTALLY_UNREGISTERED_VAR' as SnapshotEnvVar, record)).toBeUndefined()
  })

  it('overrideFor/platformFor are unchanged (the inventory does not refactor the seams)', () => {
    const record = appPathsOf({ CLAUDE_CONFIG_DIR: '/threaded' }, NO_PLATFORM)
    expect(overrideFor(record, 'CLAUDE_CONFIG_DIR')).toBe('/threaded')
    expect(platformFor(record)).toEqual(NO_PLATFORM)
  })
})

describe('AppConfig test layers carry the Effect-reachable secret and TTL', () => {
  async function readConfig(layer: ReturnType<typeof appConfigWithValues>): Promise<AppConfig['Service']> {
    return Effect.runPromise(
      Effect.gen(function* () {
        return yield* AppConfig
      }).pipe(Effect.provide(layer)),
    )
  }

  async function readEnv(layer: ReturnType<typeof appConfigWithValues>): Promise<AppConfigTestValues> {
    const config = await readConfig(layer)
    return {
      vercelGatewayApiKey: config.secrets.vercelGatewayApiKey,
      pricingCacheTtlMs: config.features.pricingCacheTtlMs,
    }
  }

  it('layerWithValues threads the gateway key + TTL, and nothing else', async () => {
    const env = await readEnv(
      appConfigWithValues({
        vercelGatewayApiKey: Redacted.make('test-key'),
        pricingCacheTtlMs: 1234,
      }),
    )
    expect(env.vercelGatewayApiKey === null ? null : Redacted.value(env.vercelGatewayApiKey)).toBe('test-key')
    expect(env.pricingCacheTtlMs).toBe(1234)
  })

  it('layerWithGatewayKey redacts the key and defaults the TTL to Infinity', async () => {
    const env = await readEnv(appConfigWithGatewayKey('test-key'))
    expect(String(env.vercelGatewayApiKey)).not.toContain('test-key')
    expect(env.vercelGatewayApiKey === null ? null : Redacted.value(env.vercelGatewayApiKey)).toBe('test-key')
    expect(env.pricingCacheTtlMs).toBe(Infinity)
  })

  it('keeps the sync path fields out of the secret and feature sections', async () => {
    const config = await readConfig(appConfigWithGatewayKey(null))
    expect(Object.keys(config.secrets)).toEqual(['vercelGatewayApiKey'])
    expect(Object.keys(config.features)).toEqual(['pricingCacheTtlMs'])
  })
})
