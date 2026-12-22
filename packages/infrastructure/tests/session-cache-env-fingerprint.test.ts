import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  type AppPaths,
  ENV_VAR_SOURCES,
  PROVIDER_ENV_KEYS,
  type ProviderOverrides,
  type SnapshotEnvVar,
} from '../src/config/environment.js'
import { computeEnvFingerprint, PROVIDER_ENV_VARS, PROVIDER_PARSE_VERSIONS } from '../src/ingestion/session-cache.js'
import { ambientAppPaths } from './support/app-config.js'

// If a threaded record changes what a provider parses without changing this fingerprint, its stale cached rows
// survive.

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

const NO_PLATFORM = { appData: null, localAppData: null, xdgConfigHome: null, xdgDataHome: null } as const

function pathsOf(overrides: ProviderOverrides = {}, fields: Partial<AppPaths> = {}): AppPaths {
  return { ...ambientAppPaths(), platform: NO_PLATFORM, overrides, ...fields }
}

function allFingerprintVars(): string[] {
  return Object.values(PROVIDER_ENV_VARS).flat()
}

/**
 * An independent oracle for the hash format: `${var}=${value}` per var with unset as empty, `parser=<version>`
 * last, joined on NUL, sha256, first 16 hex chars.
 */
function legacyFingerprint(provider: string, values: Readonly<Record<string, string>> = {}): string {
  const parts = (PROVIDER_ENV_VARS[provider] ?? []).map(v => `${v}=${values[v] ?? ''}`)
  const parseVersion = PROVIDER_PARSE_VERSIONS[provider]
  if (parseVersion) parts.push(`parser=${parseVersion}`)
  return createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16)
}

const FIELD_ENV_VARS = Object.entries(ENV_VAR_SOURCES)
  .filter(([, source]) => source.kind === 'field')
  .map(([name]) => name)

/** Providers without a resolved field among their vars. */
const OVERRIDE_PLATFORM_PROVIDERS = Object.entries(PROVIDER_ENV_VARS)
  .filter(([, vars]) => !vars.some(v => FIELD_ENV_VARS.includes(v)))
  .map(([provider]) => provider)

/** A value no machine exports, so a comparison cannot agree with the host. */
const plantedNeverOnThisMachine = '/watchtower-test/inert'

describe('the two inventories cannot drift (PROVIDER_ENV_VARS vs ENV_VAR_SOURCES)', () => {
  it('invalidates Goose and Crush when their discovery roots change', () => {
    const baseline = pathsOf()
    expect(computeEnvFingerprint('goose', pathsOf({ GOOSE_PATH_ROOT: '/other/goose' }))).not.toBe(
      computeEnvFingerprint('goose', baseline),
    )
    expect(computeEnvFingerprint('crush', pathsOf({ CRUSH_GLOBAL_DATA: '/other/crush' }))).not.toBe(
      computeEnvFingerprint('crush', baseline),
    )
    expect(
      computeEnvFingerprint('crush', pathsOf({}, { platform: { ...NO_PLATFORM, localAppData: '/other/local' } })),
    ).not.toBe(computeEnvFingerprint('crush', baseline))
  })

  it('every var the fingerprint names is covered by the snapshot inventory', () => {
    // A var with no inventory row would always hash as empty, so a cached row would survive any config change.
    expect(allFingerprintVars().filter(name => !(name in ENV_VAR_SOURCES))).toEqual([])
  })

  it('every override-shaped fingerprint var is a registered PROVIDER_ENV_KEYS member', () => {
    // `overrideFor` can only answer a registered `ProviderEnvKey`.
    for (const name of allFingerprintVars()) {
      if (ENV_VAR_SOURCES[name as keyof typeof ENV_VAR_SOURCES].kind !== 'override') continue
      expect(PROVIDER_ENV_KEYS, name).toContain(name)
    }
  })

  it('the fingerprint reads no env var directly (the source says so)', () => {
    // A direct read would put the fingerprint out of reach of a threaded record. The pattern skips prose mentions.
    const text = readFileSync(join(repoRoot, 'src', 'ingestion', 'session-cache.ts'), 'utf8')
    expect(text).not.toMatch(/\bprocess\.env\s*(\.|\[)/)
  })
})

describe('an unset var still hashes as the empty string (byte-identity pin)', () => {
  it('an all-unset record reproduces the pre-snapshot hash exactly', () => {
    // All providers but the two with a resolved field, so the exclusion cannot quietly shrink.
    expect(OVERRIDE_PLATFORM_PROVIDERS).toHaveLength(Object.keys(PROVIDER_ENV_VARS).length - 2)
    for (const provider of OVERRIDE_PLATFORM_PROVIDERS) {
      expect(computeEnvFingerprint(provider, pathsOf({})), provider).toBe(legacyFingerprint(provider))
    }
  })

  it('unthreaded, the hash still matches the ambient env read it replaced', () => {
    for (const provider of OVERRIDE_PLATFORM_PROVIDERS) {
      const ambient: Record<string, string> = {}
      for (const name of PROVIDER_ENV_VARS[provider] ?? []) {
        const raw = process.env[name]
        if (raw !== undefined) ambient[name] = raw
      }
      expect(computeEnvFingerprint(provider, ambientAppPaths()), provider).toBe(legacyFingerprint(provider, ambient))
    }
  })

  it('a defined-empty override is still a value, and still hashes as the empty string', () => {
    // An empty and an unset override hash the same on purpose: the readers skip both.
    expect(computeEnvFingerprint('claude', pathsOf({ CLAUDE_CONFIG_DIR: '' }))).toBe(
      legacyFingerprint('claude', { CLAUDE_CONFIG_DIR: '' }),
    )
    expect(computeEnvFingerprint('claude', pathsOf({ CLAUDE_CONFIG_DIR: '' }))).toBe(
      computeEnvFingerprint('claude', pathsOf({})),
    )
  })
})

describe('a threaded record moves the fingerprint for the provider that reads it', () => {
  it('an override-shaped var: a planted value changes the hash', () => {
    const empty = computeEnvFingerprint('hermes', pathsOf({}))
    const threaded = computeEnvFingerprint('hermes', pathsOf({ HERMES_HOME: '/watchtower-test/threaded/hermes' }))
    expect(threaded).not.toBe(empty)
    expect(computeEnvFingerprint('hermes', pathsOf({ HERMES_HOME: '/watchtower-test/threaded/other' }))).not.toBe(
      threaded,
    )
    expect(threaded).toBe(legacyFingerprint('hermes', { HERMES_HOME: '/watchtower-test/threaded/hermes' }))
  })

  it('a platform-shaped var: a planted platform root changes the hash', () => {
    const empty = computeEnvFingerprint('cursor', pathsOf({}))
    const threaded = computeEnvFingerprint(
      'cursor',
      pathsOf({}, { platform: { ...NO_PLATFORM, xdgDataHome: '/watchtower-test/xdg' } }),
    )
    expect(threaded).not.toBe(empty)
    expect(threaded).toBe(legacyFingerprint('cursor', { XDG_DATA_HOME: '/watchtower-test/xdg' }))
  })

  it('a var the provider does not name cannot move that provider hash', () => {
    // `hermes` depends on `HERMES_HOME` only.
    expect(computeEnvFingerprint('hermes', pathsOf({ WARP_DB_PATH: '/watchtower-test/warp.db' }))).toBe(
      computeEnvFingerprint('hermes', pathsOf({})),
    )
    expect(computeEnvFingerprint('warp', pathsOf({ WARP_DB_PATH: '/watchtower-test/warp.db' }))).not.toBe(
      computeEnvFingerprint('warp', pathsOf({})),
    )
  })

  it('every var in every provider list moves that provider hash, through its own source', () => {
    // Each var is planted through the source the inventory names, so a wrong inventory entry leaves the hash
    // unchanged.
    const value = '/watchtower-test/all'
    const allPlatform = { appData: value, localAppData: value, xdgConfigHome: value, xdgDataHome: value }
    for (const [provider, vars] of Object.entries(PROVIDER_ENV_VARS)) {
      const planted: Record<string, string> = {}
      for (const name of vars) {
        if (ENV_VAR_SOURCES[name as SnapshotEnvVar].kind === 'override') planted[name] = value
      }
      const fields: Partial<AppPaths> = { platform: allPlatform, cacheDir: value, codexHome: value }
      expect(computeEnvFingerprint(provider, pathsOf(planted as ProviderOverrides, fields)), provider).not.toBe(
        computeEnvFingerprint(provider, pathsOf({})),
      )
    }
  })

  it('a field-shaped var planted in the wrong source does NOT move the hash', () => {
    // `CODEX_HOME` is answered by the `codexHome` field, so planting it as an override is inert.
    const inert = pathsOf({ CODEX_HOME: plantedNeverOnThisMachine } as ProviderOverrides)
    expect(computeEnvFingerprint('codex', inert)).toBe(computeEnvFingerprint('codex', pathsOf({})))
  })
})

describe('field-shaped vars: the deliberate one-time re-parse', () => {
  // The resolved field is hashed, not the raw env value: hashing an unset var as empty would let a record change
  // what the provider reads while the fingerprint stood still.
  it('antigravity: a threaded cacheDir changes the hash and differs from the unset-var hash', () => {
    const resolved = computeEnvFingerprint('antigravity', pathsOf({}, { cacheDir: '/watchtower-test/cache' }))
    expect(resolved).not.toBe(computeEnvFingerprint('antigravity', pathsOf({}, { cacheDir: '/watchtower-test/other' })))
    // The resolved default never hashes as an unset var.
    expect(resolved).not.toBe(legacyFingerprint('antigravity'))
  })

  it('codex: a threaded codexHome changes the hash and differs from the unset-var hash', () => {
    const one = computeEnvFingerprint('codex', pathsOf({}, { codexHome: '/watchtower-test/codex-a' }))
    const two = computeEnvFingerprint('codex', pathsOf({}, { codexHome: '/watchtower-test/codex-b' }))
    expect(one).not.toBe(two)
    expect(one).not.toBe(legacyFingerprint('codex'))
  })

  it('only antigravity and codex name a field-shaped var, so nothing else re-parses', () => {
    expect(FIELD_ENV_VARS).toEqual(['CODEX_HOME', 'WATCHTOWER_CACHE_DIR'])
    const affected = Object.entries(PROVIDER_ENV_VARS)
      .filter(([, vars]) => vars.some(v => FIELD_ENV_VARS.includes(v)))
      .map(([provider]) => provider)
      .sort()
    expect(affected).toEqual(['antigravity', 'codex'])
  })
})
