import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'

import { isHarnessKind, resolveInstanceEnabled } from '@watchtower/shared/schemas/harness-drivers'
import type { StoredHarnessInstance, StoredHarnessSettings } from '@watchtower/shared/schemas/harness-settings'

export const INVALID_BINARY_PATH = 'The configured binary path is not executable.'
export const UNAVAILABLE_ENVIRONMENT = 'The configured Harness environment could not be decrypted.'
export const IGNORED_LAUNCH_ARGS =
  'The configured launch arguments are unsupported by this executable and were ignored.'
export const STALE_HARNESS_RUNTIME = 'Harness settings changed. Refresh and try again.'

export const ACP_SCRUBBED_ENVIRONMENT = Object.freeze([
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'XAI_API_KEY',
  'MOONSHOT_API_KEY',
  'DASHSCOPE_API_KEY',
  'QWEN_API_KEY',
  'PI_API_KEY',
  'ELECTRON_RUN_AS_NODE',
])

export const DISABLED_HARNESS = 'This Harness is disabled.'

/** Compares stored values so replacing a redacted secret counts as a runtime change. */
export function harnessRuntimeKey(settings: StoredHarnessSettings): string {
  return JSON.stringify(
    Object.entries(settings.instances)
      .sort(([left], [right]) => left.localeCompare(right))
      .flatMap(([id, instance]) => {
        const key = harnessInstanceRuntimeKey(instance)
        if (
          id === instance.driver &&
          isHarnessKind(id) &&
          instance.displayName === undefined &&
          key === harnessInstanceRuntimeKey({ driver: instance.driver })
        )
          return []
        return [[id, instance.displayName, key]]
      }),
  )
}

export function harnessInstanceRuntimeKey(instance: StoredHarnessInstance | undefined): string {
  if (!instance) return ''
  const runtime = { ...instance.config }
  delete runtime.customModels
  delete runtime.hiddenModels
  delete runtime.favoriteModels
  delete runtime.modelOrder
  return JSON.stringify([instance.driver, resolveInstanceEnabled(instance), instance.environment, runtime])
}

export function harnessInstanceEnvironment(
  instance: StoredHarnessInstance | undefined,
  environment: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const homePath = instance?.config?.homePath
  if (!homePath) return environment
  const home = /^~[\\/]/.test(homePath) ? resolve(homedir(), homePath.slice(2)) : homePath
  if (instance.driver === 'claude') return harnessSpawnEnvironment([], { CLAUDE_CONFIG_DIR: home }, environment)
  if (instance.driver === 'codex') return harnessSpawnEnvironment([], { CODEX_HOME: home }, environment)
  return environment
}

export function resolveHarnessBinaryPath(path: string): string | undefined {
  const expanded = /^~[\\/]/.test(path) ? resolve(homedir(), path.slice(2)) : path
  if (!isAbsolute(expanded)) return undefined
  const executable = resolve(expanded)
  try {
    if (!statSync(executable).isFile()) return undefined
    if (process.platform === 'win32' && !/\.exe$/i.test(executable)) {
      if (!/\.(?:cmd|bat)$/i.test(executable) || /[%!&|^<>()"\r\n]/.test(executable)) return undefined
    }
    accessSync(executable, constants.X_OK)
    return executable
  } catch {
    return undefined
  }
}

export function sameHarnessExecutable(
  first: string | null | undefined,
  second: string | null | undefined,
  platform = process.platform,
  realpath: (path: string) => string = realpathSync,
): boolean {
  if (!first || !second) return false
  try {
    const left = realpath(first)
    const right = realpath(second)
    return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
  } catch {
    return false
  }
}

export function harnessSpawnEnvironment(
  scrubEnv: readonly string[],
  overrides: Readonly<Record<string, string>>,
  defaults: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const keyFor = (key: string) => (process.platform === 'win32' ? key.toUpperCase() : key)
  const scrubbed = new Set(scrubEnv.map(keyFor))
  const entries = new Map<string, string>()
  for (const [key, value] of Object.entries(defaults)) {
    if (value !== undefined && !scrubbed.has(keyFor(key))) entries.set(keyFor(key), value)
  }
  for (const [key, value] of Object.entries(overrides)) entries.set(keyFor(key), value)
  return Object.fromEntries(entries)
}

/** cmd.exe interprets argv as shell text, so only literal, single-token settings pass through shims. */
export function shimLaunchArgs(command: string, args: readonly string[], platform = process.platform): string[] {
  const usesShim = platform === 'win32' && !command.toLowerCase().endsWith('.exe')
  return usesShim && !args.every(arg => /^[a-z0-9_./:=+-]+$/i.test(arg)) ? [] : [...args]
}

/** The SDK takes an option map, which cannot represent positional args or repeated switches. */
export function claudeExtraArgs(args: readonly string[]): Record<string, string | null> | undefined {
  const entries = new Map<string, string | null>()
  for (let index = 0; index < args.length; index++) {
    const match = /^--([a-z][a-z0-9-]*)(?:=(.*))?$/i.exec(args[index] ?? '')
    const name = match?.[1]
    if (!name || entries.has(name)) return undefined
    const next = args[index + 1]
    const value = match[2] ?? (next !== undefined && !next.startsWith('--') ? args[++index] : undefined)
    entries.set(name, value ?? null)
  }
  return Object.fromEntries(entries)
}
