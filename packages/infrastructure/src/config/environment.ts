import * as Config from 'effect/Config'
import * as ConfigProvider from 'effect/ConfigProvider'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Redacted from 'effect/Redacted'
import { homedir } from 'os'
import { join } from 'path'

/**
 * Provider path seams take one required trailing `paths: AppPaths` and keep their own fallback chain (ADR 0032).
 * The record reports raw values and never decides: seams treat empty strings differently on purpose.
 */

export function resolveGatewayKey(primaryRaw: string | undefined, fallbackRaw: string | undefined): string | null {
  const raw = primaryRaw ?? fallbackRaw
  const trimmed = raw?.trim()
  return trimmed ? trimmed : null
}

const MS_PER_HOUR: number = 60 * 60 * 1000

/**
 * 24 hours: at most one fetch a day however often the app opens, while vendor price corrections arrive without a
 * release.
 */
export const DEFAULT_PRICING_CACHE_TTL_MS: number = 24 * MS_PER_HOUR

/** Never returns `Infinity`: a cache that cannot expire would hide vendor price corrections. */
export function resolvePricingCacheTtlMs(raw: string | undefined): number {
  if (!raw) return DEFAULT_PRICING_CACHE_TTL_MS
  const hours = Number(raw)
  if (!Number.isFinite(hours) || hours <= 0) return DEFAULT_PRICING_CACHE_TTL_MS
  return hours * MS_PER_HOUR
}

/** Any non-empty value suppresses, even whitespace or `0`. */
export function resolveCursorCacheSuppressWrites(raw: string | undefined): boolean {
  return Boolean(raw)
}

/** `??` on purpose: an empty string is used verbatim. */
export function resolveCodexHome(envRaw: string | undefined, override?: string): string {
  return override ?? envRaw ?? join(homedir(), '.codex')
}

/**
 * `null` means unset, never empty. Readers normalize the same variable differently (`??` keeps `''`, others trim or
 * reject relative paths), so the raw value is kept.
 */
export interface PlatformPaths {
  readonly appData: string | null
  readonly localAppData: string | null
  readonly xdgConfigHome: string | null
  readonly xdgDataHome: string | null
}

export interface AppPaths {
  readonly cacheDir: string
  readonly codexHome: string
  readonly suppressCacheWrites: boolean
  readonly platform: PlatformPaths
  readonly overrides: ProviderOverrides
}

/**
 * The only place a provider discovery override is registered. Platform roots, `WATCHTOWER_CACHE_DIR` and
 * `CODEX_HOME` do not belong here: see `ENV_VAR_SOURCES`.
 */
export const PROVIDER_ENV_KEYS = [
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CONFIG_DIRS',
  'CODEBUFF_DATA_DIR',
  'CODEWHALE_HOME',
  'COLUMNS',
  'CRUSH_GLOBAL_DATA',
  'FACTORY_DIR',
  'GOOSE_PATH_ROOT',
  'GROK_HOME',
  'HERMES_HOME',
  'KIMI_CODE_HOME',
  'KIMI_SHARE_DIR',
  'KIRO_HOME',
  'LINGTAI_HOME',
  'LINGTAI_TUI_GLOBAL_DIR',
  'LINGTAI_TUI_HOME',
  'MUX_ROOT',
  'OPENCODE_DATA_DIR',
  'OPENCODE_DB_PREFIX',
  'QUICKWORK_HOME',
  'QWEN_DATA_DIR',
  'VIBE_HOME',
  'WARP_DB_PATH',
  'WATCHTOWER_COPILOT_DISABLE_OTEL',
  'WATCHTOWER_COPILOT_GLOBAL_STORAGE_DIR',
  'WATCHTOWER_COPILOT_JETBRAINS_DIR',
  'WATCHTOWER_COPILOT_OTEL_DB',
  'WATCHTOWER_COPILOT_SESSION_STATE_DIR',
  'WATCHTOWER_COPILOT_SESSION_STORE_DB',
  'WATCHTOWER_COPILOT_WS_STORAGE_DIR',
  'WATCHTOWER_DESKTOP_SESSIONS_DIR',
  'WATCHTOWER_MUX_DIR',
  'WATCHTOWER_OPEN_DESIGN_DIR',
  'WATCHTOWER_PROGRESS',
  'WATCHTOWER_VERBOSE',
  'ZS_DATA_DIR',
] as const

export type ProviderEnvKey = (typeof PROVIDER_ENV_KEYS)[number]

/**
 * Registered variables still read straight from `process.env`. Must stay empty: a test checks it against the
 * provider sources.
 */
export const REMAINING_DIRECT_ENV_READS: Readonly<Record<string, readonly string[]>> = {}

export type ProviderOverrides = Readonly<Partial<Record<ProviderEnvKey, string>>>

/** Empty strings are kept verbatim; only `undefined` means unset. */
export function resolveProviderOverrides(read: EnvReader): ProviderOverrides {
  const overrides: Record<string, string> = {}
  for (const key of PROVIDER_ENV_KEYS) {
    const value = read(key)
    if (value !== undefined) overrides[key] = value
  }
  return overrides
}

/** The record replaces the ambient environment: a key it does not carry is unset, never read from `process.env`. */
export function overrideFor(paths: AppPaths, key: ProviderEnvKey): string | undefined {
  return paths.overrides[key]
}

export function platformFor(paths: AppPaths): PlatformPaths {
  return paths.platform
}

/** Fields that hold an already resolved value (variable, else default), unlike the raw `overrides` and `platform`. */
export type SnapshotFieldName = 'cacheDir' | 'codexHome'

export type PlatformEnvVar = 'APPDATA' | 'LOCALAPPDATA' | 'XDG_CONFIG_HOME' | 'XDG_DATA_HOME'
export type PlatformPathsField = 'appData' | 'localAppData' | 'xdgConfigHome' | 'xdgDataHome'

export type FieldEnvVar = 'WATCHTOWER_CACHE_DIR' | 'CODEX_HOME'

/**
 * `override` and `platform` answer with the raw string; `field` answers with the resolved value, even when the
 * variable is unset.
 */
export type EnvVarSource =
  | { readonly kind: 'override' }
  | { readonly kind: 'platform'; readonly field: PlatformPathsField }
  | { readonly kind: 'field'; readonly field: SnapshotFieldName }

/**
 * Which record source answers each variable name. The env fingerprint uses it to hash what a seam reads; reading
 * `process.env` instead would leave stale cached rows when the record changes.
 */
export const ENV_VAR_SOURCES = {
  APPDATA: { kind: 'platform', field: 'appData' },
  CLAUDE_CONFIG_DIR: { kind: 'override' },
  CLAUDE_CONFIG_DIRS: { kind: 'override' },
  CODEBUFF_DATA_DIR: { kind: 'override' },
  CODEWHALE_HOME: { kind: 'override' },
  CODEX_HOME: { kind: 'field', field: 'codexHome' },
  COLUMNS: { kind: 'override' },
  CRUSH_GLOBAL_DATA: { kind: 'override' },
  FACTORY_DIR: { kind: 'override' },
  GOOSE_PATH_ROOT: { kind: 'override' },
  GROK_HOME: { kind: 'override' },
  HERMES_HOME: { kind: 'override' },
  KIMI_CODE_HOME: { kind: 'override' },
  KIMI_SHARE_DIR: { kind: 'override' },
  KIRO_HOME: { kind: 'override' },
  LINGTAI_HOME: { kind: 'override' },
  LINGTAI_TUI_GLOBAL_DIR: { kind: 'override' },
  LINGTAI_TUI_HOME: { kind: 'override' },
  LOCALAPPDATA: { kind: 'platform', field: 'localAppData' },
  MUX_ROOT: { kind: 'override' },
  OPENCODE_DATA_DIR: { kind: 'override' },
  OPENCODE_DB_PREFIX: { kind: 'override' },
  QUICKWORK_HOME: { kind: 'override' },
  QWEN_DATA_DIR: { kind: 'override' },
  VIBE_HOME: { kind: 'override' },
  WARP_DB_PATH: { kind: 'override' },
  WATCHTOWER_CACHE_DIR: { kind: 'field', field: 'cacheDir' },
  WATCHTOWER_COPILOT_DISABLE_OTEL: { kind: 'override' },
  WATCHTOWER_COPILOT_GLOBAL_STORAGE_DIR: { kind: 'override' },
  WATCHTOWER_COPILOT_JETBRAINS_DIR: { kind: 'override' },
  WATCHTOWER_COPILOT_OTEL_DB: { kind: 'override' },
  WATCHTOWER_COPILOT_SESSION_STATE_DIR: { kind: 'override' },
  WATCHTOWER_COPILOT_SESSION_STORE_DB: { kind: 'override' },
  WATCHTOWER_COPILOT_WS_STORAGE_DIR: { kind: 'override' },
  WATCHTOWER_DESKTOP_SESSIONS_DIR: { kind: 'override' },
  WATCHTOWER_MUX_DIR: { kind: 'override' },
  WATCHTOWER_OPEN_DESIGN_DIR: { kind: 'override' },
  WATCHTOWER_PROGRESS: { kind: 'override' },
  WATCHTOWER_VERBOSE: { kind: 'override' },
  XDG_CONFIG_HOME: { kind: 'platform', field: 'xdgConfigHome' },
  XDG_DATA_HOME: { kind: 'platform', field: 'xdgDataHome' },
  ZS_DATA_DIR: { kind: 'override' },
} as const satisfies Readonly<Record<ProviderEnvKey, EnvVarSource>> &
  Readonly<Record<PlatformEnvVar, { kind: 'platform'; field: PlatformPathsField }>> &
  Readonly<Record<FieldEnvVar, { kind: 'field'; field: SnapshotFieldName }>>

export type SnapshotEnvVar = keyof typeof ENV_VAR_SOURCES

export const SNAPSHOT_ENV_VARS: readonly SnapshotEnvVar[] = Object.freeze(
  Object.keys(ENV_VAR_SOURCES) as SnapshotEnvVar[],
)

/** The cast only widens the key type; the inventory keeps names valid. */
function overrideValue(record: AppPaths, name: SnapshotEnvVar): string | undefined {
  return (record.overrides as Readonly<Partial<Record<SnapshotEnvVar, string>>>)[name]
}

export function resolveSnapshotEnvVar(name: SnapshotEnvVar, record: AppPaths): string | undefined {
  const source: EnvVarSource | undefined = ENV_VAR_SOURCES[name]
  switch (source?.kind) {
    case 'platform':
      return record.platform[source.field] ?? undefined
    case 'field':
      return record[source.field]
    default:
      // Also reached by an unregistered name through a cast: it reads as unset rather than throwing mid-scan.
      return overrideValue(record, name)
  }
}

export type EnvReader = (name: string) => string | undefined

export function resolvePlatformPaths(read: EnvReader): PlatformPaths {
  return {
    appData: read('APPDATA') ?? null,
    localAppData: read('LOCALAPPDATA') ?? null,
    xdgConfigHome: read('XDG_CONFIG_HOME') ?? null,
    xdgDataHome: read('XDG_DATA_HOME') ?? null,
  }
}

export const readAppPathsEffect = (defaultCacheDir: string): Effect.Effect<AppPaths> =>
  pathsConfig(defaultCacheDir).pipe(Effect.orDie)

/** Empty strings are kept because they are real values to the seams. */
export const readProcessAppPathsEffect = (defaultCacheDir: string): Effect.Effect<AppPaths> =>
  readAppPathsEffect(defaultCacheDir).pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ preserveEmptyStrings: true })),
  )

export function defaultCacheDir(): string {
  return join(homedir(), '.cache', 'watchtower')
}

// These pieces never fail: an unset variable and a provider that cannot answer both read as `undefined`.

/** `''` survives when the provider keeps empty strings. */
export function optionalEnvString(name: string): Config.Config<string | undefined> {
  return Config.String(name).pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
    Config.orElse(() => Config.succeed(undefined)),
  )
}

export function optionalEnvSecret(name: string): Config.Config<Redacted.Redacted<string> | undefined> {
  return Config.Redacted(name).pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
    Config.orElse(() => Config.succeed(undefined)),
  )
}

export function readOptionalEnv(name: string): Effect.Effect<string | undefined> {
  return optionalEnvString(name).pipe(Effect.orDie)
}

export function pathsConfig(defaultCacheDir: string): Config.Config<AppPaths> {
  const variables = Object.fromEntries(SNAPSHOT_ENV_VARS.map(name => [name, optionalEnvString(name)])) as Record<
    SnapshotEnvVar,
    Config.Config<string | undefined>
  >
  return Config.all({
    values: Config.all(variables),
    suppressCacheWrites: optionalEnvString('WATCHTOWER_SUPPRESS_CACHE_WRITES'),
  }).pipe(
    Config.map(({ values, suppressCacheWrites }) =>
      appPathsFromEnv(
        name => (name === 'WATCHTOWER_SUPPRESS_CACHE_WRITES' ? suppressCacheWrites : values[name as SnapshotEnvVar]),
        defaultCacheDir,
      ),
    ),
  )
}

/** `''` is a value; only `undefined` is unset. */
export function appPathsFromEnv(read: EnvReader, defaultCacheDir: string): AppPaths {
  return {
    cacheDir: read('WATCHTOWER_CACHE_DIR') ?? defaultCacheDir,
    codexHome: resolveCodexHome(read('CODEX_HOME')),
    suppressCacheWrites: resolveCursorCacheSuppressWrites(read('WATCHTOWER_SUPPRESS_CACHE_WRITES')),
    platform: resolvePlatformPaths(read),
    overrides: resolveProviderOverrides(read),
  }
}

export const gatewayKeyConfig: Config.Config<Redacted.Redacted<string> | null> = Config.all([
  optionalEnvSecret('AI_GATEWAY_API_KEY'),
  optionalEnvSecret('VERCEL_OIDC_TOKEN'),
]).pipe(
  Config.map(([primary, fallback]) => {
    const key = resolveGatewayKey(
      primary === undefined ? undefined : Redacted.value(primary),
      fallback === undefined ? undefined : Redacted.value(fallback),
    )
    return key === null ? null : Redacted.make(key)
  }),
)

export const pricingCacheTtlConfig: Config.Config<number> = optionalEnvString('WATCHTOWER_PRICING_TTL_HOURS').pipe(
  Config.map(resolvePricingCacheTtlMs),
)

export interface AppSecrets {
  readonly vercelGatewayApiKey: Redacted.Redacted<string> | null
}

export const secretsConfig: Config.Config<AppSecrets> = Config.all({ vercelGatewayApiKey: gatewayKeyConfig })

export interface FeatureToggles {
  readonly pricingCacheTtlMs: number
  /** Development only: where agent drivers record replay transcripts. Nothing is recorded when unset. */
  readonly driverTranscriptsDir?: string | undefined
}

export const featuresConfig: Config.Config<FeatureToggles> = Config.all({
  pricingCacheTtlMs: pricingCacheTtlConfig,
  driverTranscriptsDir: optionalEnvString('WATCHTOWER_DRIVER_TRANSCRIPTS_DIR').pipe(
    Config.map(value => value?.trim() || undefined),
  ),
})
