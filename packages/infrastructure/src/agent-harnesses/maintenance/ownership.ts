import { posix, win32 } from 'node:path'

import type { CommandRunner } from '@watchtower/core/ports/process'
import * as Effect from 'effect/Effect'

import type { HarnessMaintenanceSpec } from '../harnesses/types.js'
import { resolveHomebrew } from './homebrew.js'
import { type MaintenanceHost, resolveShimTarget } from './host.js'
import {
  commandLine,
  firstLine,
  type HarnessInstallation,
  type HarnessLocation,
  installationPath,
  MANUAL_REASONS,
  manualOnly,
  normalizePath,
  pathsFor,
  probeCommand,
  trimSlashes,
} from './installation.js'
import { nativeLatestLookup } from './native-release.js'
import { resolveMise, resolveVitePlus, resolveVolta } from './version-managers.js'
import { supportsPnpmAllowBuild } from './versions.js'

const isBunGlobal = (path: string) => /\/\.bun\/bin\/[^/]+$/.test(normalizePath(path))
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

/** The variable that points the native updater at the home owning this installation, which can differ from the default. */
function nativeHomeEnv(spec: HarnessMaintenanceSpec, location: HarnessLocation): Readonly<Record<string, string>> {
  if (!spec.nativeHome) return {}
  for (const path of [location.realPath, location.commandPath]) {
    const index = path.replaceAll('\\', '/').search(spec.nativeHome.before)
    if (index < 0) continue
    const home = path.slice(0, index)
    // A root keeps its separator: `C:` alone is relative to the drive's current folder.
    const isRoot = home === '' || /^[a-z]:$/i.test(home)
    return { [spec.nativeHome.env]: isRoot ? path.slice(0, index + 1) : home }
  }
  return {}
}

function resolveNative(
  kind: string,
  spec: HarnessMaintenanceSpec,
  location: HarnessLocation,
  host: MaintenanceHost,
): HarnessInstallation | null {
  const { nativeUpdate, nativePathMarkers = [] } = spec
  const paths = [location.commandPath, location.realPath].map(normalizePath)
  if (!nativeUpdate || !paths.some(path => nativePathMarkers.some(marker => path.includes(marker)))) return null
  const name = location.commandPath.split(/[\\/]/).pop() ?? location.commandPath
  return {
    ownership: 'native',
    update: {
      executable: location.commandPath,
      ...commandLine(name, nativeUpdate),
      lockKey: `native:${kind}`,
      env: nativeHomeEnv(spec, location),
      ...(spec.nativeUpdateTakesVersion ? { exact: version => commandLine(name, [...nativeUpdate, version]) } : {}),
    },
    latest: nativeLatestLookup(spec, host),
    manualCommand: null,
  }
}

/** Global installs of bun, pnpm and Yarn, recognised by the folder each one keeps them in. */
const resolveGlobalFolder = Effect.fn('resolveGlobalFolder')(function* (
  packageName: string,
  location: HarnessLocation,
  host: MaintenanceHost,
) {
  const paths = [location.commandPath, location.realPath]
  const bunCommand = paths.find(isBunGlobal)
  if (bunCommand !== undefined) {
    // Without BUN_INSTALL, bun could look at and update another global install.
    const path = pathsFor(host)
    const bunInstall = path.dirname(path.dirname(bunCommand))
    return {
      ownership: 'bun',
      update: {
        executable: 'bun',
        ...commandLine('bun', ['add', '-g', `${packageName}@latest`]),
        lockKey: 'bun-global',
        env: { BUN_INSTALL: bunInstall },
      },
      latest: { _tag: 'bun', packageName, bunInstall },
      manualCommand: null,
    } satisfies HarnessInstallation
  }
  if (paths.some(isPnpmGlobal)) {
    // pnpm 10 skips unapproved build scripts; the approval flag needs 10.4+.
    const version = yield* probeCommand(host, 'pnpm', ['--version'])
    const allowBuild = supportsPnpmAllowBuild(firstLine(version ?? '')) ? [`--allow-build=${packageName}`] : []
    const add = (tag: string) => commandLine('pnpm', ['add', '-g', ...allowBuild, `${packageName}@${tag}`])
    return {
      ownership: 'pnpm',
      // pnpm 11 can resolve `@latest` to an older release (minimumReleaseAge); an exact version always installs.
      update: { executable: 'pnpm', ...add('latest'), lockKey: 'pnpm-global', exact: add },
      latest: { _tag: 'pnpm', packageName },
      manualCommand: null,
    } satisfies HarnessInstallation
  }
  if (paths.some(isYarnGlobal)) {
    return {
      ownership: 'yarn',
      update: {
        executable: 'yarn',
        ...commandLine('yarn', ['global', 'add', `${packageName}@latest`]),
        lockKey: 'yarn-global',
      },
      latest: { _tag: 'yarn', packageName },
      manualCommand: null,
    } satisfies HarnessInstallation
  }
  return null
})

const resolveNpm = Effect.fn('resolveNpm')(function* (
  packageName: string,
  location: HarnessLocation,
  host: MaintenanceHost,
) {
  const output = yield* probeCommand(host, 'npm', ['prefix', '-g'])
  const globalPrefix = firstLine(output ?? '')
  const prefix =
    npmPrefixFromPath(location, packageName, host) ?? npmPrefixFromPath(location, packageName, host, globalPrefix)
  if (prefix === null) return null
  const key = (path: string) => trimSlashes(installationPath(host.realpath(path), host.platform))
  // The default global prefix needs no flag, which keeps the argv free of paths on Windows shims.
  const isDefault = globalPrefix !== null && key(globalPrefix) === key(prefix)
  const args = [
    'install',
    '-g',
    ...(isDefault ? [] : ['--prefix', prefix]),
    // npm 12 runs install scripts only for approved packages; older versions ignore the flag, at most with a warning.
    `--allow-scripts=${packageName}`,
    `${packageName}@latest`,
  ]
  return {
    ownership: 'npm',
    update: { executable: 'npm', ...commandLine('npm', args), lockKey: `npm-global:${key(prefix)}` },
    latest: { _tag: 'npm', packageName, prefix },
    manualCommand: null,
  } satisfies HarnessInstallation
})

/** Installs only the system's own tool may change. */
function resolveSystemManaged(
  spec: HarnessMaintenanceSpec,
  location: HarnessLocation,
  host: MaintenanceHost,
): HarnessInstallation | null {
  const paths = [location.commandPath, location.realPath]
  if (paths.some(isNixStore)) return manualOnly('manual', MANUAL_REASONS.nix)
  if (host.platform !== 'win32') return paths.some(isMacPorts) ? manualOnly('manual', MANUAL_REASONS.macports) : null
  if (paths.some(isWinGet)) return manualOnly('manual', MANUAL_REASONS.winget)
  if (!paths.some(path => isChocolatey(path, host.env))) return null
  const packageName = spec.chocolateyPackage
  return packageName
    ? manualOnly('manual', MANUAL_REASONS.chocolatey, `choco upgrade ${packageName}`, {
        _tag: 'chocolatey',
        packageName,
      })
    : manualOnly('manual', MANUAL_REASONS.chocolatey)
}

/**
 * Who installed the Harness CLI and how to update it (ADR 0048 §4). Order: mise (its shim can live in the Nix store),
 * read-only and system installers, the native self-updater, Vite+, bun / pnpm / Yarn, Volta, npm (proven by its
 * prefix), Homebrew (proven by `brew --prefix`), else manual.
 */
export const resolveInstallation = Effect.fn('resolveInstallation')(function* (
  kind: string,
  spec: HarnessMaintenanceSpec,
  found: HarnessLocation,
  host: MaintenanceHost,
): Effect.fn.Return<HarnessInstallation, never, CommandRunner> {
  if (found.bundled) return manualOnly('bundled', MANUAL_REASONS.bundled)
  const shimTarget =
    found.realPath === host.realpath(found.commandPath) ? resolveShimTarget(found.commandPath, host) : null
  const location = shimTarget ? { ...found, realPath: shimTarget } : found
  const packageName = spec.npmPackage

  const managed = (yield* resolveMise(spec, location, host)) ?? resolveSystemManaged(spec, location, host)
  if (managed) return managed
  // A native-looking launcher can still delegate to an npm global.
  const isNpmGlobal = packageName !== undefined && npmPrefixFromPath(location, packageName, host) !== null
  const native = isNpmGlobal ? null : resolveNative(kind, spec, location, host)
  if (native) return native
  if (packageName) {
    const owned =
      resolveVitePlus(packageName, location, host) ??
      (yield* resolveGlobalFolder(packageName, location, host)) ??
      resolveVolta(packageName, location, host) ??
      (yield* resolveNpm(packageName, location, host))
    if (owned) return owned
  }
  const homebrew = yield* resolveHomebrew(location, host)
  if (homebrew) return homebrew

  const npmHint = packageName ? `npm install -g ${packageName}@latest` : null
  return normalizePath(location.commandPath + '\n' + location.realPath).includes('/node_modules/')
    ? manualOnly('manual', MANUAL_REASONS.project, npmHint)
    : manualOnly('unknown', MANUAL_REASONS.unknown, npmHint)
})
