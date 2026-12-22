import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

import type { HarnessMaintenanceSpec } from '../harnesses/types.js'
import type { MaintenanceHost } from './host.js'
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

/** Installations owned by a tool version manager: Volta, mise and Vite+ (ADR 0048 §4). */

// ── Volta ────────────────────────────────────────────────────────────────────

const VOLTA_SCRIPTS = new Set(['@echo off\nvolta run %~n0 %*', '#!/bin/bash\nvolta run "$(basename $0)" "$@"'])

/** A Volta shim only names Volta; the package image beside it proves which package it runs. */
export function resolveVolta(
  packageName: string,
  location: HarnessLocation,
  host: MaintenanceHost,
): HarnessInstallation | null {
  const path = pathsFor(host)
  const home = path.dirname(path.dirname(location.commandPath))
  if (!host.exists(path.join(home, 'tools', 'image', 'packages', ...packageName.split('/')))) return null
  const isShim = /\/volta-shim(?:\.exe)?$/.test(normalizePath(location.realPath))
  const script = host.readShim(location.realPath)?.replaceAll('\r\n', '\n').trimEnd()
  if (!isShim && !VOLTA_SCRIPTS.has(script ?? '')) return null
  return {
    ownership: 'volta',
    update: {
      executable: 'volta',
      ...commandLine('volta', ['install', `${packageName}@latest`]),
      lockKey: 'volta',
      env: { VOLTA_HOME: home },
    },
    latest: { _tag: 'registry', packageName },
    manualCommand: null,
  }
}

// ── mise ─────────────────────────────────────────────────────────────────────

const miseInstall = Schema.Struct({
  install_path: Schema.String,
  requested_version: Schema.optional(Schema.NullOr(Schema.String)),
  active: Schema.optional(Schema.Boolean),
})
const decodeToolInstalls = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(miseInstall)))
const decodeAllInstalls = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Array(miseInstall))),
)

const isMiseBinary = (path: string) => /\/mise(?:\.exe)?$/.test(normalizePath(path))

/** The path below `folder` of a mise data directory, or null when it is not in one. */
function belowMise(path: string, folder: 'shims' | 'installs', host: MaintenanceHost): string | null {
  const custom = host.env.MISE_DATA_DIR
  const roots = ['/mise', ...(custom ? [trimSlashes(normalizePath(custom))] : [])]
  for (const root of roots) {
    const [, below] = normalizePath(path).split(`${root}/${folder}/`, 2)
    if (below !== undefined) return below
  }
  return null
}

/** Null when mise does not own the CLI. `mise upgrade` moves only an active `latest` install, and only a shim or the
 *  `latest` link follows it there; anything else (a pinned version, another tool's binary) stays manual. */
export const resolveMise = Effect.fn('resolveMise')(function* (
  spec: HarnessMaintenanceSpec,
  location: HarnessLocation,
  host: MaintenanceHost,
) {
  const isShim = belowMise(location.commandPath, 'shims', host) !== null || isMiseBinary(location.realPath)
  const installed = belowMise(location.realPath, 'installs', host)
  // npm globals under mise's own Node belong to npm, which proves their prefix.
  if (!isShim && (installed === null || installed.startsWith('node/'))) return null
  const manual = manualOnly('manual', MANUAL_REASONS.mise)
  const tool = spec.miseTool
  const mise = host.which('mise') ?? (isMiseBinary(location.realPath) ? location.realPath : null)
  if (!tool || !mise) return manual
  const path = pathsFor(host)
  // A shim runs whatever mise resolves for its own name.
  if (isShim && path.basename(location.commandPath).replace(/\.(?:exe|cmd|bat)$/i, '') !== tool) return manual

  const key = (value: string) => installationPath(value, host.platform)
  const isUnder = (value: string, dir: string) => key(value).startsWith(`${trimSlashes(key(dir))}/`)
  const which = yield* probeCommand(host, mise, ['which', tool])
  const resolved = which === null ? null : firstLine(which)
  if (resolved === null) return manual
  const binary = host.realpath(resolved)
  if (!isShim && key(binary) !== key(location.realPath)) return manual

  const listing = yield* probeCommand(host, mise, ['ls', '--json', '--installed', tool])
  const install = Option.getOrUndefined(decodeToolInstalls(listing ?? ''))?.find(
    candidate =>
      candidate.active === true &&
      candidate.requested_version === 'latest' &&
      isUnder(binary, host.realpath(candidate.install_path)),
  )
  if (!install) return manual
  if (!isShim) {
    const toolDir = path.dirname(trimSlashes(install.install_path))
    const links = [toolDir, host.realpath(toolDir)].map(dir => path.join(dir, 'latest'))
    if (!links.some(link => isUnder(location.commandPath, link))) return manual
  }
  // `mise upgrade <short name>` skips a tool configured by its backend name, such as `npm:<package>`.
  const all = yield* probeCommand(host, mise, ['ls', '--json', '--installed'])
  const configured = Object.entries(Option.getOrUndefined(decodeAllInstalls(all ?? '')) ?? {}).find(([, installs]) =>
    installs.some(candidate => candidate.install_path === install.install_path),
  )
  return {
    ownership: 'mise',
    update: { executable: mise, ...commandLine('mise', ['upgrade', configured?.[0] ?? tool]), lockKey: 'mise' },
    latest: { _tag: 'mise', mise, tool },
    manualCommand: null,
  } satisfies HarnessInstallation
})

// ── Vite+ ────────────────────────────────────────────────────────────────────

const VITE_PLUS_SHIM = /\/(?:\.vite-plus|\.local\/share\/vite-plus|appdata\/local\/vite-plus)\/bin\/[^/]+$/
const decodeVitePlusConfig = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ shimMode: Schema.optional(Schema.Unknown) })),
)

/** Vite+ keeps one shim per globally installed package binary. In `system_first` mode the shim runs another copy. */
export function resolveVitePlus(
  packageName: string,
  location: HarnessLocation,
  host: MaintenanceHost,
): HarnessInstallation | null {
  const shim = [location.commandPath, location.realPath].find(path => VITE_PLUS_SHIM.test(normalizePath(path)))
  if (shim === undefined) return null
  const path = pathsFor(host)
  const dataDir = path.dirname(path.dirname(shim))
  // The XDG layout keeps the configuration apart from the data.
  const isXdg = !host.env.VP_HOME && normalizePath(dataDir).endsWith('/.local/share/vite-plus')
  const xdgConfig = host.env.XDG_CONFIG_HOME || path.join(dataDir, '..', '..', '..', '.config')
  const config = [...(isXdg ? [path.join(xdgConfig, 'vite-plus')] : []), dataDir]
    .map(dir => host.readText(path.join(dir, 'config.json')))
    .find(text => text !== null)
  if (Option.getOrUndefined(decodeVitePlusConfig(config ?? ''))?.shimMode === 'system_first')
    return manualOnly('manual', MANUAL_REASONS.vitePlus)
  return {
    ownership: 'vite-plus',
    update: { executable: 'vp', ...commandLine('vp', ['i', '-g', packageName]), lockKey: 'vite-plus-global' },
    latest: { _tag: 'registry', packageName },
    manualCommand: null,
  }
}
