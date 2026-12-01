import { posix, win32 } from 'node:path'

import * as Effect from 'effect/Effect'

import type { HarnessMaintenanceSpec } from '@/infrastructure/agent-harnesses/harnesses/types.js'
import type { HarnessInstallationOwnership } from '@/shared/schemas/harness-maintenance.js'

import { type MaintenanceHost, resolveShimTarget } from './host.js'
import { probeMaintenanceCommand } from './launcher.js'
import { supportsPnpmAllowBuild } from './versions.js'

/** Where the Harness CLI was found. `bundled` means it ships inside Watchtower's own node_modules. */
export interface HarnessLocation {
  readonly commandPath: string
  readonly realPath: string
  readonly bundled: boolean
}

/** How the user's package manager reports the latest version for this installation. */
export type LatestLookup =
  | { readonly _tag: 'npm'; readonly packageName: string; readonly prefix: string }
  | { readonly _tag: 'pnpm'; readonly packageName: string }
  | { readonly _tag: 'bun' | 'yarn'; readonly packageName: string }
  | { readonly _tag: 'brew'; readonly name: string; readonly kind: 'formula' | 'cask'; readonly brew: string }
  | { readonly _tag: 'none' }

export interface UpdateCommand {
  readonly executable: string
  readonly args: readonly string[]
  /** Display-only (`npm install -g …`). */
  readonly display: string
  /** Installations sharing a key (one npm prefix, Homebrew) update one after another. */
  readonly lockKey: string
  readonly env?: Readonly<Record<string, string>>
}

export interface HarnessInstallation {
  readonly ownership: HarnessInstallationOwnership
  readonly update: UpdateCommand | null
  readonly latest: LatestLookup
  /** Copyable command for a manual install, when one is known. */
  readonly manualCommand: string | null
  readonly manualReason?: string
}

export const MANUAL_REASONS = {
  bundled: 'Updates with Watchtower.',
  nix: 'Installed from the Nix store. Update it with Nix.',
  winget: 'Installed by WinGet. Update it with WinGet.',
  chocolatey: 'Installed by Chocolatey. Update it from an elevated shell.',
  macports: 'Installed by MacPorts. Update it with MacPorts.',
  brewPrefix: 'Installed by a Homebrew that is not on PATH. Update it with that Homebrew.',
  project: "Installed inside another project's node_modules. Update it there.",
  unknown: 'Watchtower cannot tell how this Harness was installed. Update it with the tool that installed it.',
} as const

/** Lower case with forward slashes, for marker matching. */
export function normalizePath(path: string): string {
  return path.replaceAll('\\', '/').toLowerCase()
}

const trimSlashes = (path: string) => path.replace(/[\\/]+$/, '')

function quoteDisplayWord(word: string): string {
  return /^[\w./:\\@=+-]+$/.test(word) ? word : `"${word.replaceAll('"', '\\"')}"`
}

function displayCommand(executable: string, args: readonly string[]): string {
  return [executable, ...args].map(quoteDisplayWord).join(' ')
}

const isBunGlobal = (path: string) => normalizePath(path).includes('/.bun/bin/')
const isYarnGlobal = (path: string) => /\/yarn\/(?:data\/)?global\/node_modules\//.test(normalizePath(path))
function isPnpmGlobal(path: string): boolean {
  const normalized = normalizePath(path)
  return ['/.local/share/pnpm/', '/library/pnpm/', '/local/share/pnpm/', '/appdata/local/pnpm/', '/pnpm/global/'].some(
    marker => normalized.includes(marker),
  )
}
const isNixStore = (path: string) => normalizePath(path).startsWith('/nix/store/')
const isWinGet = (path: string) => /\/(?:microsoft\/)?winget\/(?:links|packages)\//.test(normalizePath(path))
const isMacPorts = (path: string) => normalizePath(path).startsWith('/opt/local/')
function isChocolatey(path: string, env: MaintenanceHost['env']): boolean {
  const normalized = normalizePath(path)
  if (normalized.includes('/chocolatey/bin/') || normalized.includes('/chocolatey/lib/')) return true
  const root = env.ChocolateyInstall
  return root !== undefined && root !== '' && normalized.startsWith(`${normalizePath(trimSlashes(root))}/`)
}

const HOMEBREW_KEG = /^(.*)\/(cellar|caskroom)\/([^/]+)\/[^/]+\//i

export function installationPath(path: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? normalizePath(win32.normalize(path)) : posix.normalize(path)
}

/** The global prefix that contains the resolved CLI in its package directory. */
function npmPrefixFromPath(
  location: HarnessLocation,
  packageName: string,
  host: MaintenanceHost,
  globalPrefix: string | null = null,
): string | null {
  const windows = host.platform === 'win32'
  const slashed = windows
    ? win32.normalize(location.realPath).replaceAll('\\', '/')
    : posix.normalize(location.realPath)
  const normalized = installationPath(location.realPath, host.platform)
  const packageDir = windows ? packageName.toLowerCase() : packageName
  if (globalPrefix !== null && (windows ? win32 : posix).isAbsolute(globalPrefix)) {
    const root = trimSlashes(installationPath(host.realpath(globalPrefix), host.platform))
    if (normalized.startsWith(`${root}/node_modules/${packageDir}/`)) return globalPrefix
  }
  const segment = `/${windows ? '' : 'lib/'}node_modules/${packageDir}/`
  const index = normalized.lastIndexOf(segment)
  if (index >= 0 && !normalized.slice(0, index).includes('/node_modules/')) {
    const prefix = slashed.slice(0, index)
    if (!windows) return prefix || '/'
    const shimDir = win32.dirname(location.commandPath)
    const realShimDir = trimSlashes(installationPath(host.realpath(shimDir), host.platform))
    // A conventional Windows npm launcher lives beside the owning node_modules directory.
    if (realShimDir === trimSlashes(installationPath(prefix + '/', host.platform))) return shimDir
  }
  return null
}

const firstLine = (text: string) =>
  text
    .split(/\r?\n/)
    .find(line => line.trim() !== '')
    ?.trim() ?? null

/** Runs a short probe through the user's own CLI; null on any failure or non-zero exit. */
const probeCommand = (host: MaintenanceHost, command: string, args: readonly string[]) =>
  Effect.map(probeMaintenanceCommand(host, command, args), result => (result?.exitCode === 0 ? result.stdout : null))

function manualOnly(
  ownership: HarnessInstallationOwnership,
  reason: string,
  manualCommand: string | null,
): HarnessInstallation {
  return { ownership, update: null, latest: { _tag: 'none' }, manualCommand, manualReason: reason }
}

/**
 * Who installed the Harness CLI and how to update it (ADR 0048 §4). Order: read-only and
 * system installers first, then the native self-updater, then bun / pnpm / yarn, npm (proven by its
 * prefix), Homebrew (proven by `brew --prefix`), else manual.
 */
export const resolveInstallation = Effect.fn('resolveInstallation')(function* (
  kind: string,
  spec: HarnessMaintenanceSpec,
  location: HarnessLocation,
  host: MaintenanceHost,
) {
  const shimTarget =
    location.realPath === host.realpath(location.commandPath) ? resolveShimTarget(location.commandPath, host) : null
  if (shimTarget) location = { ...location, realPath: shimTarget }
  const packageName = spec.npmPackage
  const npmHint = packageName ? `npm install -g ${packageName}@latest` : null
  if (location.bundled) return manualOnly('bundled', MANUAL_REASONS.bundled, null)
  const paths = [location.commandPath, location.realPath]
  if (paths.some(isNixStore)) return manualOnly('manual', MANUAL_REASONS.nix, null)
  if (host.platform === 'win32' && paths.some(isWinGet)) return manualOnly('manual', MANUAL_REASONS.winget, null)
  if (host.platform === 'win32' && paths.some(path => isChocolatey(path, host.env)))
    return manualOnly('manual', MANUAL_REASONS.chocolatey, null)
  if (host.platform !== 'win32' && paths.some(isMacPorts)) return manualOnly('manual', MANUAL_REASONS.macports, null)

  const npmPrefix = packageName ? npmPrefixFromPath(location, packageName, host) : null
  const markers = spec.nativePathMarkers ?? []
  if (
    spec.nativeUpdate &&
    npmPrefix === null &&
    paths.some(path => markers.some(marker => normalizePath(path).includes(marker)))
  ) {
    return {
      ownership: 'native',
      update: {
        executable: location.commandPath,
        args: spec.nativeUpdate,
        display: displayCommand(location.commandPath.split(/[\\/]/).pop() ?? location.commandPath, spec.nativeUpdate),
        lockKey: `native:${kind}`,
      },
      // Native updaters have no check mode: Watchtower cannot know the latest version without running it.
      latest: { _tag: 'none' },
      manualCommand: null,
    } satisfies HarnessInstallation
  }

  if (packageName && paths.some(isBunGlobal)) {
    const args = ['add', '-g', `${packageName}@latest`]
    return {
      ownership: 'bun',
      update: { executable: 'bun', args, display: displayCommand('bun', args), lockKey: 'bun-global' },
      latest: { _tag: 'bun', packageName },
      manualCommand: null,
    } satisfies HarnessInstallation
  }
  if (packageName && paths.some(isPnpmGlobal)) {
    // pnpm 10 skips unapproved build scripts; the approval flag needs 10.4+.
    const version = yield* probeCommand(host, 'pnpm', ['--version'])
    const args = [
      'add',
      '-g',
      ...(supportsPnpmAllowBuild(version === null ? null : firstLine(version)) ? [`--allow-build=${packageName}`] : []),
      `${packageName}@latest`,
    ]
    return {
      ownership: 'pnpm',
      update: { executable: 'pnpm', args, display: displayCommand('pnpm', args), lockKey: 'pnpm-global' },
      latest: { _tag: 'pnpm', packageName },
      manualCommand: null,
    } satisfies HarnessInstallation
  }
  if (packageName && paths.some(isYarnGlobal)) {
    const args = ['global', 'add', `${packageName}@latest`]
    return {
      ownership: 'yarn',
      update: { executable: 'yarn', args, display: displayCommand('yarn', args), lockKey: 'yarn-global' },
      latest: { _tag: 'yarn', packageName },
      manualCommand: null,
    } satisfies HarnessInstallation
  }

  if (packageName) {
    const globalPrefixOutput = yield* probeCommand(host, 'npm', ['prefix', '-g'])
    const globalPrefix = globalPrefixOutput === null ? null : firstLine(globalPrefixOutput)
    const prefix = npmPrefix ?? npmPrefixFromPath(location, packageName, host, globalPrefix)
    if (prefix !== null) {
      // The default global prefix needs no flag, which keeps the argv free of paths on Windows shims.
      const isDefault =
        globalPrefix !== null &&
        trimSlashes(installationPath(host.realpath(globalPrefix), host.platform)) ===
          trimSlashes(installationPath(host.realpath(prefix), host.platform))
      const args = ['install', '-g', ...(isDefault ? [] : ['--prefix', prefix]), `${packageName}@latest`]
      return {
        ownership: 'npm',
        update: {
          executable: 'npm',
          args,
          display: displayCommand('npm', args),
          lockKey: `npm-global:${trimSlashes(installationPath(host.realpath(prefix), host.platform))}`,
        },
        latest: { _tag: 'npm', packageName, prefix },
        manualCommand: null,
      } satisfies HarnessInstallation
    }
  }

  const keg = HOMEBREW_KEG.exec(location.realPath.replaceAll('\\', '/'))
  if (keg) {
    const [, prefix = '', cellar = '', name = ''] = keg
    const brewKind = cellar.toLowerCase() === 'cellar' ? 'formula' : 'cask'
    const kegBrew = `${prefix}/bin/brew`
    const brew = host.exists(kegBrew) ? kegBrew : host.which('brew')
    const brewPrefixOutput = brew ? yield* probeCommand(host, brew, ['--prefix']) : null
    const brewPrefix = brewPrefixOutput === null ? null : firstLine(brewPrefixOutput)
    const manualArgs = brewKind === 'cask' ? ['upgrade', '--cask', name] : ['upgrade', name]
    if (!brew || !brewPrefix || normalizePath(trimSlashes(host.realpath(brewPrefix))) !== normalizePath(prefix)) {
      return manualOnly('manual', MANUAL_REASONS.brewPrefix, displayCommand('brew', manualArgs))
    }
    return {
      ownership: 'brew',
      update: { executable: brew, args: manualArgs, display: displayCommand('brew', manualArgs), lockKey: 'homebrew' },
      latest: { _tag: 'brew', name, kind: brewKind, brew },
      manualCommand: null,
    } satisfies HarnessInstallation
  }

  if (paths.some(path => normalizePath(path).includes('/node_modules/')))
    return manualOnly('manual', MANUAL_REASONS.project, npmHint)
  return manualOnly('unknown', MANUAL_REASONS.unknown, npmHint)
})

/** Equal installations: the same owner, update command and lock. */
export function sameInstallation(a: HarnessInstallation, b: HarnessInstallation): boolean {
  return (
    a.ownership === b.ownership &&
    a.update?.lockKey === b.update?.lockKey &&
    a.update?.executable === b.update?.executable &&
    (a.update?.args ?? []).join('\0') === (b.update?.args ?? []).join('\0')
  )
}
