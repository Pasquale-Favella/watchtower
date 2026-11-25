import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'

import { type HarnessKind, resolveInstanceEnabled } from '@/shared/schemas/harness-drivers.js'
import {
  HARNESS_KINDS,
  type HarnessCustomModel,
  type HarnessInstanceView,
  type StoredHarnessInstance,
  type StoredHarnessSettings,
} from '@/shared/schemas/harness-settings.js'

export const INVALID_BINARY_PATH = 'The configured binary path is not executable.'
export const UNAVAILABLE_ENVIRONMENT = 'The configured Harness environment could not be decrypted.'
export const IGNORED_LAUNCH_ARGS =
  'The configured launch arguments are unsupported by this executable and were ignored.'
export const STALE_HARNESS_RUNTIME = 'Harness settings changed. Refresh and try again.'

/** The runtime-relevant settings of a spec-backed kind's default instance (ADR 0049: default id = kind). */
export interface HarnessKindSettings {
  readonly enabled: boolean
  readonly binaryPath?: string
  readonly launchArgs?: readonly string[]
  readonly environment?: StoredHarnessInstance['environment'] | HarnessInstanceView['environment']
  readonly customModels?: readonly HarnessCustomModel[]
}

/** Undefined when the default instance of `kind` was never edited (the Harness defaults apply). */
export function harnessKindSettings(
  instances: Readonly<Record<string, StoredHarnessInstance | HarnessInstanceView>>,
  kind: HarnessKind,
): HarnessKindSettings | undefined {
  const instance = Object.hasOwn(instances, kind) ? instances[kind] : undefined
  if (!instance) return undefined
  const config = instance.config
  return {
    enabled: resolveInstanceEnabled(instance),
    ...(config?.binaryPath !== undefined ? { binaryPath: config.binaryPath } : {}),
    ...(config?.launchArgs !== undefined ? { launchArgs: config.launchArgs } : {}),
    ...(instance.environment !== undefined ? { environment: instance.environment } : {}),
    ...(config?.customModels !== undefined ? { customModels: config.customModels } : {}),
  }
}

/** Compare stored values so replacing a redacted secret counts as a runtime change. */
export function harnessRuntimeKey(settings: StoredHarnessSettings): string {
  return JSON.stringify(HARNESS_KINDS.map(kind => harnessKindRuntimeKey(harnessKindSettings(settings.instances, kind))))
}

export function harnessKindRuntimeKey(entry: HarnessKindSettings | undefined): string {
  return JSON.stringify([entry?.enabled ?? true, entry?.binaryPath, entry?.launchArgs ?? [], entry?.environment ?? []])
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

/** cmd.exe interprets argv as shell text. Only pass literal, single-token settings through shims. */
export function shimLaunchArgs(command: string, args: readonly string[], platform = process.platform): string[] {
  const usesShim = platform === 'win32' && !command.toLowerCase().endsWith('.exe')
  return usesShim && !args.every(arg => /^[a-z0-9_./:=+-]+$/i.test(arg)) ? [] : [...args]
}

/** The SDK accepts an option map. It cannot represent positional args or repeated switches. */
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
