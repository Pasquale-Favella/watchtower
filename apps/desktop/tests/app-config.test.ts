import { readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { claudeCatalogEnvironmentConfig } from '@watchtower/infrastructure/agent-harnesses/prompt-catalog'
import { AppConfig } from '@watchtower/infrastructure/config/app-config'
import { DEFAULT_PRICING_CACHE_TTL_MS } from '@watchtower/infrastructure/config/environment'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as ConfigProvider from 'effect/ConfigProvider'
import * as Effect from 'effect/Effect'
import * as Redacted from 'effect/Redacted'
import ts from 'typescript'

import { desktopConfig } from '@/platform/electron/main/desktop-config.js'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const workspaceRoot = join(repoRoot, '..', '..')
const MS_PER_HOUR = 60 * 60 * 1000

const withEnvironment = (environment: Record<string, unknown>, options?: { readonly preserveEmptyStrings: boolean }) =>
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(environment, options))

const readAppConfig = (defaultCacheDir: string) =>
  Effect.gen(function* () {
    return yield* AppConfig
  }).pipe(Effect.provide(AppConfig.layer(defaultCacheDir)))

const unwrap = (value: Redacted.Redacted<string> | null): string | null =>
  value === null ? null : Redacted.value(value)

describe('AppConfig', () => {
  it.effect('reads paths, secrets and features from the ConfigProvider', () =>
    Effect.gen(function* () {
      const config = yield* readAppConfig('/root/cache').pipe(
        withEnvironment({
          WATCHTOWER_CACHE_DIR: '/env/cache',
          CODEX_HOME: '/env/codex',
          WATCHTOWER_SUPPRESS_CACHE_WRITES: '1',
          LOCALAPPDATA: '/local',
          CLAUDE_CONFIG_DIR: '/claude',
          AI_GATEWAY_API_KEY: '  gateway-key  ',
          WATCHTOWER_PRICING_TTL_HOURS: '6',
        }),
      )

      expect(config.paths).toMatchObject({
        cacheDir: '/env/cache',
        codexHome: '/env/codex',
        suppressCacheWrites: true,
        platform: { appData: null, localAppData: '/local', xdgConfigHome: null, xdgDataHome: null },
        overrides: { CLAUDE_CONFIG_DIR: '/claude' },
      })
      expect(unwrap(config.secrets.vercelGatewayApiKey)).toBe('gateway-key')
      expect(config.features.pricingCacheTtlMs).toBe(6 * MS_PER_HOUR)
    }),
  )

  it.effect('falls back to the root cache directory and the defaults when nothing is set', () =>
    Effect.gen(function* () {
      const config = yield* readAppConfig('/root/cache').pipe(withEnvironment({}))

      expect(config.paths.cacheDir).toBe('/root/cache')
      expect(config.paths.codexHome).toBe(join(homedir(), '.codex'))
      expect(config.paths.suppressCacheWrites).toBe(false)
      expect(config.paths.overrides).toEqual({})
      expect(config.secrets.vercelGatewayApiKey).toBeNull()
      expect(config.features.pricingCacheTtlMs).toBe(DEFAULT_PRICING_CACHE_TTL_MS)
    }),
  )

  it.effect('keeps the gateway key redacted and falls back to VERCEL_OIDC_TOKEN', () =>
    Effect.gen(function* () {
      const config = yield* readAppConfig('/root/cache').pipe(withEnvironment({ VERCEL_OIDC_TOKEN: 'oidc-token' }))
      const key = config.secrets.vercelGatewayApiKey

      expect(Redacted.isRedacted(key)).toBe(true)
      expect(String(key)).not.toContain('oidc-token')
      expect(JSON.stringify(config)).not.toContain('oidc-token')
      expect(unwrap(key)).toBe('oidc-token')
    }),
  )

  it.effect('keeps empty strings when the provider preserves them, as the main provider does', () =>
    Effect.gen(function* () {
      const config = yield* readAppConfig('/root/cache').pipe(
        withEnvironment(
          { WATCHTOWER_CACHE_DIR: '', XDG_CONFIG_HOME: '', AI_GATEWAY_API_KEY: '' },
          { preserveEmptyStrings: true },
        ),
      )

      expect(config.paths.cacheDir).toBe('')
      expect(config.paths.platform.xdgConfigHome).toBe('')
      expect(config.secrets.vercelGatewayApiKey).toBeNull()
    }),
  )

  it.effect('layerWithPaths keeps the given paths and reads secrets and switches from its own environment', () =>
    Effect.gen(function* () {
      const paths = {
        cacheDir: '/from-main/cache',
        codexHome: '/from-main/codex',
        suppressCacheWrites: true,
        platform: { appData: null, localAppData: null, xdgConfigHome: null, xdgDataHome: null },
        overrides: {},
      }
      const config = yield* Effect.gen(function* () {
        return yield* AppConfig
      }).pipe(
        Effect.provide(AppConfig.layerWithPaths(paths)),
        withEnvironment({
          WATCHTOWER_CACHE_DIR: '/worker/cache',
          AI_GATEWAY_API_KEY: ' worker-key ',
          WATCHTOWER_PRICING_TTL_HOURS: '3',
        }),
      )

      expect(config.paths).toEqual(paths)
      expect(unwrap(config.secrets.vercelGatewayApiKey)).toBe('worker-key')
      expect(config.features.pricingCacheTtlMs).toBe(3 * MS_PER_HOUR)
    }),
  )
})

describe('component config pieces', () => {
  it.effect('desktopConfig reads the dev renderer URL and the AppImage path', () =>
    Effect.gen(function* () {
      const set = yield* desktopConfig.pipe(
        withEnvironment({ ELECTRON_RENDERER_URL: 'http://localhost:5173', APPIMAGE: '/opt/Watchtower.AppImage' }),
      )
      const unset = yield* desktopConfig.pipe(withEnvironment({}))

      expect(set).toEqual({ rendererUrl: 'http://localhost:5173', appImage: '/opt/Watchtower.AppImage' })
      expect(unset).toEqual({ rendererUrl: undefined, appImage: undefined })
    }),
  )

  it.effect('the Claude catalog reads its three variables raw', () =>
    Effect.gen(function* () {
      const environment = yield* claudeCatalogEnvironmentConfig.pipe(
        withEnvironment({ CLAUDE_CONFIG_DIR: ' ~/claude ', PROGRAMDATA: 'C:\\ProgramData' }),
      )

      expect(environment).toEqual({
        configDirectory: ' ~/claude ',
        pluginCacheDirectory: undefined,
        programData: 'C:\\ProgramData',
      })
    }),
  )
})

/**
 * Every `process.env` read left in the backend, by why it stays. Configuration goes through a ConfigProvider
 * (AppConfig and its component pieces); what remains builds or inspects the environment of a child process, or is
 * the config plumbing itself. A new read has to be added here with its reason, or moved onto Config.
 */
const PROCESS_ENV_READS: Readonly<Record<string, string>> = {
  'packages/infrastructure/src/agent-harnesses/antigravity/install-service.ts':
    'resolves a binary override against the spawn env',
  'packages/infrastructure/src/agent-harnesses/antigravity/launcher.ts':
    'base environment of the spawned Antigravity CLI',
  'packages/infrastructure/src/agent-harnesses/drivers/claude/driver.ts':
    'passes the execution keys on to the Claude process',
  'packages/infrastructure/src/agent-harnesses/maintenance/host.ts': 'host environment for maintenance commands',
  'packages/infrastructure/src/agent-harnesses/refresh-path.ts': 'refreshes PATH inherited by spawned harnesses',
  'packages/infrastructure/src/agent-harnesses/runtime-settings.ts': 'base environment of spawned harnesses',
  'packages/infrastructure/src/filesystem/project-provisioner.ts': 'clears inherited GIT_* variables for git init',
  'packages/infrastructure/src/process/executable.ts': 'PATH lookup for spawned executables',
  'packages/infrastructure/src/terminal/terminal-host.ts': 'environment of terminal shells',
  'packages/infrastructure/src/workspace/devices.ts': 'Android SDK lookup and the environment of adb/emulator',
  'apps/server/src/main-runtime.ts': "the server's one ConfigProvider",
  'apps/server/src/bin.ts': 'drops the run-as-node flag so no child process inherits it',
  'apps/desktop/src/platform/electron/main/desktop-config.ts': "the shell's one ConfigProvider",
  'apps/desktop/src/platform/electron/main/server/server-process.ts': 'base environment of the launched server',
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(entry.name) ? [path] : []
  })
}

function readsProcessEnv(path: string): boolean {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest)
  let found = false
  const visit = (node: ts.Node): void => {
    if (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'process' &&
      (ts.isPropertyAccessExpression(node)
        ? node.name.text === 'env'
        : ts.isStringLiteral(node.argumentExpression) && node.argumentExpression.text === 'env')
    )
      found = true
    if (!found) ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

describe('process.env inventory', () => {
  it('reads process.env only where the environment of a child process or the config plumbing needs it', () => {
    // The db and workspace worker entries under workers/ still build their own provider (see the AppConfig hand-off).
    const workers = join('apps', 'server', 'src', 'workers')
    const readers = [
      join('packages', 'core', 'src'),
      join('packages', 'infrastructure', 'src'),
      join('apps', 'desktop', 'src', 'platform'),
      join('apps', 'server', 'src'),
    ]
      .flatMap(area => sourceFiles(join(workspaceRoot, area)))
      .map(path => relative(workspaceRoot, path))
      .filter(path => !path.startsWith(workers))
      .filter(path => readsProcessEnv(join(workspaceRoot, path)))
      .map(path => path.split(sep).join('/'))
      .sort()

    expect(readers).toEqual(Object.keys(PROCESS_ENV_READS).sort())
  })
})
