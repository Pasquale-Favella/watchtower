import type * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import type { HarnessSettingsError } from '@/core/ports/harness-settings.js'
import { which } from '@/infrastructure/process/executable.js'
import { harnessKindSchema, type StoredHarnessSettings } from '@/shared/schemas/harness-settings.js'

import { harnessKindSettings, INVALID_BINARY_PATH, resolveHarnessBinaryPath } from './runtime-settings.js'

export { executablePathEnv, which } from '@/infrastructure/process/executable.js'

import { harnessSpecs } from '@/infrastructure/agent-harnesses/harnesses/index.js'
import type { HarnessSpec } from '@/infrastructure/agent-harnesses/harnesses/types.js'

import type { ValidatedNativeHarnessExecutable } from './native-executables.js'

/**
 * The Harness registry (ADR 0016 / ticket 20): auto-detects installed
 * coding-agent CLIs on the host, in parallel to — never merged with — the
 * read-only Provider registry. A provider is a data source; a harness is an
 * executable the app can drive. A tool that is both (claude, opencode) appears
 * in both registries keyed by the same tool name. Detection is pure over an
 * injectable command lookup, so the registry logic is unit-testable without
 * any CLI installed.
 *
 * The registry is driven by spec files under agents/harnesses/ — a new
 * harness is a new spec file, never an edit to this core module.
 */

export type HarnessAuthStatus = 'configured' | 'unauthenticated' | 'unknown'

export interface HarnessInfo {
  /** Stable managed-instance key; omitted only by legacy test fixtures. */
  instanceId?: string
  /** The CLI command name — also the Provider-registry key when both exist. */
  name: string
  /** Canonical tool name — the registry key (claude, opencode, gemini, …). */
  kind: string
  displayName: string
  /** Resolved executable path on this host (Windows adds .exe/.cmd/.bat). */
  bin: string
  /** Absolute JS entry of a BUNDLED ACP server (resolved from the app's own
   *  node_modules, no global install) — present only when detection fell back
   *  to the spec's `bundled` package. The runtime spawns it with Node. */
  bundledEntry?: string
  /** Env vars scrubbed before spawn so the CLI falls back to its own login. */
  scrubEnv: readonly string[]
  /** Legacy detection-only auth result. IPC probes do not populate it. */
  authStatus?: HarnessAuthStatus
  unavailable?: { readonly status: 'disabled' | 'error'; readonly message: string }
  binaryOverride?: string
  nativeExecutable?: ValidatedNativeHarnessExecutable
  nativeOnly?: boolean
  launchArgs?: readonly string[]
  launchWarning?: string
  resolveEnvironment?: Effect.Effect<Readonly<Record<string, string>>, HarnessSettingsError>
  isRuntimeCurrent?: Effect.Effect<boolean>
  customModelIds?: Effect.Effect<readonly string[]>
}

export interface DetectOptions {
  /** Injectable command lookup — defaults to the real PATH probe. */
  commandExists?: (cmd: string) => string | null
  /** Optional auth probe per harness; default reports 'unknown'. */
  authProbe?: (kind: string) => Promise<HarnessAuthStatus>
  /** Bundled-harness resolver — app-specific (`app.getAppPath()`), so the
   *  wiring layer injects it (ipc.ts); default is none, keeping detection
   *  PATH-pure and the core module electron-free. */
  resolveBundled?: (spec: HarnessSpec) => string | null
  /** Override spec list for tests (defaults to harnessSpecs). */
  specs?: readonly HarnessSpec[]
  /** Stored Harness Instances; each spec reads its default instance (id = kind). */
  settings?: StoredHarnessSettings['instances']
  resolveOverride?: (path: string) => string | undefined
  resolveNativeCodex?: () => string | null
}

const isHarnessKind = Schema.is(harnessKindSchema)

export async function detectHarnesses(options: DetectOptions = {}): Promise<HarnessInfo[]> {
  const commandExists = options.commandExists ?? which
  const authProbe = options.authProbe
  const resolveBundled = options.resolveBundled ?? (() => null)
  const specs = options.specs ?? harnessSpecs
  const found: HarnessInfo[] = []
  for (const spec of specs) {
    const settings = isHarnessKind(spec.kind) ? harnessKindSettings(options.settings ?? {}, spec.kind) : undefined
    const info = {
      instanceId: spec.kind,
      name: spec.kind,
      kind: spec.kind,
      displayName: spec.displayName,
      scrubEnv: spec.scrubEnv,
    }
    if (settings?.enabled === false) {
      found.push({ ...info, bin: '', unavailable: { status: 'disabled', message: 'This Harness is disabled.' } })
      continue
    }
    if (settings?.binaryPath !== undefined) {
      const binaryOverride = (options.resolveOverride ?? resolveHarnessBinaryPath)(settings.binaryPath)
      if (!binaryOverride) {
        found.push({ ...info, bin: '', unavailable: { status: 'error', message: INVALID_BINARY_PATH } })
      } else if (spec.requires?.some(cmd => !commandExists(cmd))) {
        found.push({
          ...info,
          bin: binaryOverride,
          unavailable: { status: 'error', message: 'The Harness requires a companion executable on PATH.' },
        })
      } else {
        found.push({ ...info, bin: binaryOverride, binaryOverride, launchArgs: settings.launchArgs ?? [] })
      }
      continue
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
    // PATH wins; the spec's bundled package is the fallback so a harness
    // whose ACP server ships inside the app is drivable without a global
    // install (codex: @agentclientprotocol/codex-acp; claude: the Claude
    // Agent SDK; pi: the pi-acp adapter).
    if (!bin) {
      const entry = resolveBundled(spec)
      if (entry) {
        bin = entry
        bundledEntry = entry
      }
    }
    const nativeOnly = !bin && spec.kind === 'codex'
    if (nativeOnly) bin = options.resolveNativeCodex?.() ?? null
    // Companion gate: an ACP server that shells out to another CLI (pi-acp
    // spawns the base `pi` binary) is only drivable when that companion is
    // ALSO on PATH — otherwise the first run would fail at spawn. Applies to
    // both the PATH probe and the bundled fallback.
    if (bin && spec.requires?.some(cmd => !commandExists(cmd))) continue
    if (bin) {
      found.push({
        ...info,
        bin,
        ...(bundledEntry ? { bundledEntry } : {}),
        ...(nativeOnly ? { nativeOnly: true } : {}),
        ...(settings?.launchArgs ? { launchArgs: settings.launchArgs } : {}),
        ...(authProbe ? { authStatus: await authProbe(spec.kind) } : {}),
      })
    }
  }
  return found
}

export { harnessSpecs } from '@/infrastructure/agent-harnesses/harnesses/index.js'
