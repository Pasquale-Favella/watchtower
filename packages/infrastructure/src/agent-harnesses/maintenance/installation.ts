import { posix, win32 } from 'node:path'

import type { HarnessInstallationOwnership } from '@watchtower/shared/schemas/harness-maintenance'
import * as Effect from 'effect/Effect'

import type { MaintenanceHost } from './host.js'
import { probeMaintenanceCommand } from './launcher.js'

/** Where the Harness CLI was found. `bundled` means it ships inside Watchtower's own node_modules. */
export interface HarnessLocation {
  readonly commandPath: string
  readonly realPath: string
  readonly bundled: boolean
}

/** Who can name the latest version for this installation. */
export type LatestLookup =
  | { readonly _tag: 'npm'; readonly packageName: string; readonly prefix: string }
  | { readonly _tag: 'pnpm' | 'yarn'; readonly packageName: string }
  | { readonly _tag: 'bun'; readonly packageName: string; readonly bunInstall: string }
  /** The `latest` tag, read through the user's npm. */
  | { readonly _tag: 'registry'; readonly packageName: string }
  | { readonly _tag: 'brew'; readonly name: string; readonly kind: 'formula' | 'cask'; readonly brew: string }
  | { readonly _tag: 'mise'; readonly mise: string; readonly tool: string }
  | { readonly _tag: 'chocolatey'; readonly packageName: string }
  /** The vendor's release channel, which its native updater installs from. */
  | { readonly _tag: 'release'; readonly url: string; readonly format: 'version' | 'rust-tag' }
  | { readonly _tag: 'none' }

interface CommandLine {
  readonly args: readonly string[]
  /** Display-only (`npm install -g …`). */
  readonly display: string
}

export interface UpdateCommand extends CommandLine {
  readonly executable: string
  /** Installations sharing a key (one npm prefix, Homebrew) update one after another. */
  readonly lockKey: string
  readonly env?: Readonly<Record<string, string>>
  /** Installs one known version, for a tool that may resolve "latest" to something else. */
  readonly exact?: (version: string) => CommandLine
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
  mise: 'Managed by mise in a way Watchtower cannot update. Update it with mise.',
  vitePlus: 'Vite+ is set to run the system copy of this Harness. Update it with the tool that installed it.',
  brewPrefix: 'Installed by a Homebrew that Watchtower cannot run. Update it with that Homebrew.',
  project: "Installed inside another project's node_modules. Update it there.",
  generation: 'The latest release is a new generation of this Harness. Install it yourself to move to it.',
  unknown: 'Watchtower cannot tell how this Harness was installed. Update it with the tool that installed it.',
} as const

/** Lower case with forward slashes, for marker matching. */
export function normalizePath(path: string): string {
  return path.replaceAll('\\', '/').toLowerCase()
}

export const trimSlashes = (path: string) => path.replace(/[\\/]+$/, '')

/** One spelling per path: case-insensitive with forward slashes on Windows. */
export function installationPath(path: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? normalizePath(win32.normalize(path)) : posix.normalize(path)
}

export const pathsFor = (host: MaintenanceHost) => (host.platform === 'win32' ? win32 : posix)

function quoteDisplayWord(word: string): string {
  return /^[\w./:\\@=+-]+$/.test(word) ? word : `"${word.replaceAll('"', '\\"')}"`
}

/** Arguments with the text shown for them; `name` is the command as a user would type it. */
export function commandLine(name: string, args: readonly string[]): CommandLine {
  return { args, display: [name, ...args].map(quoteDisplayWord).join(' ') }
}

export const firstLine = (text: string) =>
  text
    .split(/\r?\n/)
    .find(line => line.trim() !== '')
    ?.trim() ?? null

/** Runs a short probe through the user's own CLI; null on any failure or non-zero exit. */
export const probeCommand = (
  host: MaintenanceHost,
  command: string,
  args: readonly string[],
  options?: Parameters<typeof probeMaintenanceCommand>[3],
) =>
  Effect.map(probeMaintenanceCommand(host, command, args, options), result =>
    result?.exitCode === 0 ? result.stdout : null,
  )

export function manualOnly(
  ownership: HarnessInstallationOwnership,
  reason: string,
  manualCommand: string | null = null,
  latest: LatestLookup = { _tag: 'none' },
): HarnessInstallation {
  return { ownership, update: null, latest, manualCommand, manualReason: reason }
}

/** The update with the known latest version filled in, for the tools that need to be told. */
export function commandForVersion(command: UpdateCommand, version: string | null): UpdateCommand {
  return version !== null && command.exact ? { ...command, ...command.exact(version) } : command
}

/** Equal installations: the same owner, update command and lock. */
export function sameInstallation(a: HarnessInstallation, b: HarnessInstallation): boolean {
  return (
    a.ownership === b.ownership &&
    a.update?.lockKey === b.update?.lockKey &&
    a.update?.executable === b.update?.executable &&
    (a.update?.args ?? []).join('\0') === (b.update?.args ?? []).join('\0')
  )
}
