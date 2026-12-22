import type { HarnessLaunch } from '@watchtower/core/ports/harness-launchers'
import type { HarnessSettingsError } from '@watchtower/core/ports/harness-settings'
import { resolveInstanceEnabled } from '@watchtower/shared/schemas/harness-drivers'
import { type StoredHarnessInstance, type StoredHarnessSettings } from '@watchtower/shared/schemas/harness-settings'
import type * as Effect from 'effect/Effect'

import { which } from '../process/executable.js'
import { DISABLED_HARNESS, INVALID_BINARY_PATH, resolveHarnessBinaryPath } from './runtime-settings.js'

export { executablePathEnv, which } from '../process/executable.js'

import { harnessSpecs } from './harnesses/index.js'
import type { HarnessSpec } from './harnesses/types.js'
import type { ValidatedNativeHarnessExecutable } from './native-executables.js'

export type HarnessAuthStatus = 'configured' | 'unauthenticated' | 'unknown'

export interface HarnessInfo {
  instanceId?: string
  /** The CLI command name, which is also the Provider-registry key when both exist. */
  name: string
  kind: string
  displayName: string
  bin: string
  /**
   * Absolute JS entry of an ACP server bundled in the app's node_modules; set only when the PATH lookup found
   * nothing.
   */
  bundledEntry?: string
  /** Scrubbed before spawn so the CLI falls back to its own login. */
  scrubEnv: readonly string[]
  /** IPC probes do not populate this. */
  authStatus?: HarnessAuthStatus
  unavailable?: { readonly status: 'disabled' | 'error'; readonly message: string }
  binaryOverride?: string
  nativeExecutable?: ValidatedNativeHarnessExecutable
  nativeOnly?: boolean
  launchArgs?: readonly string[]
  launchWarning?: string
  resolvedLaunch?: HarnessLaunch
  resolveEnvironment?: Effect.Effect<Readonly<Record<string, string>>, HarnessSettingsError>
  isRuntimeCurrent?: Effect.Effect<boolean>
  customModelIds?: Effect.Effect<readonly string[]>
}

export interface DetectOptions {
  commandExists?: (cmd: string) => string | null
  authProbe?: (kind: string) => Promise<HarnessAuthStatus>
  /** Injected because it depends on `app.getAppPath()` and this module must stay electron-free. */
  resolveBundled?: (spec: HarnessSpec) => string | null
  specs?: readonly HarnessSpec[]
  settings?: StoredHarnessSettings['instances']
  resolveOverride?: (path: string) => string | undefined
  resolveNativeCodex?: () => string | null
}

export async function detectHarnesses(options: DetectOptions = {}): Promise<HarnessInfo[]> {
  const specs = options.specs ?? harnessSpecs
  const instances = options.settings ?? {}
  const found: HarnessInfo[] = []
  for (const spec of specs) {
    const detected = await detectInstance(
      spec,
      spec.kind,
      Object.hasOwn(instances, spec.kind) ? instances[spec.kind] : undefined,
      options,
    )
    if (detected) found.push(detected)
  }
  for (const [id, instance] of Object.entries(instances)) {
    if (id === instance.driver) continue
    const spec = specs.find(candidate => candidate.kind === instance.driver)
    if (!spec) continue
    const detected = await detectInstance(spec, id, instance, options)
    found.push(
      detected ?? {
        instanceId: id,
        name: spec.kind,
        kind: spec.kind,
        displayName: instance.displayName ?? spec.displayName,
        bin: '',
        scrubEnv: spec.scrubEnv,
        unavailable: { status: 'error', message: 'The Harness executable could not be found.' },
      },
    )
  }
  return found
}

/**
 * Disabled instances are never probed or launched; the path only lets the Providers list tell a harness the user
 * turned off from one that is absent. '' means absent.
 */
function locateDisabledBinary(
  spec: HarnessSpec,
  settings: StoredHarnessInstance['config'],
  options: DetectOptions,
): string {
  if (settings?.binaryPath !== undefined)
    return (options.resolveOverride ?? resolveHarnessBinaryPath)(settings.binaryPath) ?? ''
  const commandExists = options.commandExists ?? which
  for (const cmd of spec.commands) {
    const found = commandExists(cmd)
    if (found) return found
  }
  return options.resolveBundled?.(spec) ?? (spec.kind === 'codex' ? options.resolveNativeCodex?.() : null) ?? ''
}

async function detectInstance(
  spec: HarnessSpec,
  instanceId: string,
  instance: StoredHarnessInstance | undefined,
  options: DetectOptions,
): Promise<HarnessInfo | undefined> {
  const commandExists = options.commandExists ?? which
  const settings = instance?.config
  const info = {
    instanceId,
    name: spec.kind,
    kind: spec.kind,
    displayName: instance?.displayName ?? spec.displayName,
    scrubEnv: spec.scrubEnv,
  }
  if (instance && !resolveInstanceEnabled(instance)) {
    const bin = locateDisabledBinary(spec, settings, options)
    return { ...info, bin, unavailable: { status: 'disabled', message: DISABLED_HARNESS } }
  }
  if (settings?.binaryPath !== undefined) {
    const binaryOverride = (options.resolveOverride ?? resolveHarnessBinaryPath)(settings.binaryPath)
    if (!binaryOverride) {
      return { ...info, bin: '', unavailable: { status: 'error', message: INVALID_BINARY_PATH } }
    }
    if (spec.requires?.some(cmd => !commandExists(cmd))) {
      return {
        ...info,
        bin: binaryOverride,
        unavailable: { status: 'error', message: 'The Harness requires a companion executable on PATH.' },
      }
    }
    return { ...info, bin: binaryOverride, binaryOverride, launchArgs: settings.launchArgs ?? [] }
  }
  let bin: string | null = null
  let bundledEntry: string | undefined
  for (const cmd of spec.commands) {
    const foundBin = commandExists(cmd)
    if (foundBin) {
      bin = foundBin
      break
    }
  }
  // PATH wins; the bundled package makes a harness drivable without a global install.
  if (!bin) {
    const entry = options.resolveBundled?.(spec)
    if (entry) {
      bin = entry
      bundledEntry = entry
    }
  }
  const nativeOnly = !bin && spec.kind === 'codex'
  if (nativeOnly) bin = options.resolveNativeCodex?.() ?? null
  // An ACP server that shells out to another CLI (pi-acp spawns `pi`) would fail at spawn without it.
  if (!bin || spec.requires?.some(cmd => !commandExists(cmd))) return undefined
  return {
    ...info,
    bin,
    ...(bundledEntry ? { bundledEntry } : {}),
    ...(nativeOnly ? { nativeOnly: true } : {}),
    ...(settings?.launchArgs ? { launchArgs: settings.launchArgs } : {}),
    ...(options.authProbe ? { authStatus: await options.authProbe(spec.kind) } : {}),
  }
}

export { harnessSpecs } from './harnesses/index.js'
