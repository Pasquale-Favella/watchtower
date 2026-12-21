import { basename, delimiter, isAbsolute, win32 } from 'node:path'

import { CommandRunner } from '@watchtower/core/ports/process'
import * as Effect from 'effect/Effect'

import { executablePathEnv } from '../process/executable.js'

// Electron adds resourcesPath to process; this package compiles without Electron's types.
type ElectronProcess = NodeJS.Process & { readonly resourcesPath: string }

const PATH_MARKER = 'WATCHTOWER_HARNESS_PATH='
const WINDOWS_PATH_COMMAND = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
  "$paths = 'Machine', 'User' | ForEach-Object { [Environment]::GetEnvironmentVariable('Path', $_) }",
  `[Console]::WriteLine('${PATH_MARKER}' + [Environment]::ExpandEnvironmentVariables(($paths -join ';')))`,
].join('; ')

interface HarnessPathOptions {
  readonly platform?: NodeJS.Platform
  readonly environment?: NodeJS.ProcessEnv
  readonly appDirectories?: readonly string[]
  /** Supplies the expanded Machine and User PATH, in that order. */
  readonly readWindowsPath?: Effect.Effect<string | undefined>
}

function appOwnsPath(entry: string, appDirectories: readonly string[]): boolean {
  if (!win32.isAbsolute(entry) || win32.parse(entry).root.length === 1) return false
  return appDirectories.some(directory => {
    if (!win32.isAbsolute(directory)) return false
    const relative = win32.relative(directory, entry)
    return !win32.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..\\')
  })
}

const readHarnessPath = Effect.fnUntraced(function* (windows: boolean, environment: NodeJS.ProcessEnv) {
  const shell = windows
    ? win32.join(environment.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : environment.SHELL
  if (!shell || !(windows ? win32.isAbsolute(shell) : isAbsolute(shell))) return
  const shellPath = basename(shell) === 'fish' ? '(string join : $PATH)' : '"$PATH"'
  const args = windows
    ? ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_PATH_COMMAND]
    : ['-ilc', `printf '\\n${PATH_MARKER}%s\\n' ${shellPath}`]
  const runner = yield* CommandRunner
  const output = yield* runner.run(shell, args, { timeoutMs: 4_000 }).pipe(Effect.option)
  if (output._tag === 'None' || output.value.exitCode !== 0) return
  return output.value.stdout
    .split(/\r?\n/)
    .findLast(line => line.startsWith(PATH_MARKER))
    ?.slice(PATH_MARKER.length)
})

/** A failed login shell or registry read leaves the inherited PATH usable. */
export const refreshHarnessPath = Effect.fn('refreshHarnessPath')(function* (options: HarnessPathOptions = {}) {
  const platform = options.platform ?? process.platform
  const environment = options.environment ?? process.env
  const windows = platform === 'win32'
  const freshPath = yield* windows && options.readWindowsPath
    ? options.readWindowsPath
    : readHarnessPath(windows, environment)
  if (freshPath === undefined || (!windows && freshPath === '')) return
  const inherited = executablePathEnv(environment, platform)
  if (!windows) {
    environment.PATH = [...new Set([freshPath, inherited].flatMap(path => path.split(delimiter)).filter(Boolean))].join(
      delimiter,
    )
    return
  }
  const appDirectories =
    options.appDirectories ??
    // Use the app's executable and resources directories as the only inherited PATH roots.
    (process.versions.electron ? [win32.dirname(process.execPath), (process as ElectronProcess).resourcesPath] : [])
  const keyFor = (entry: string) => win32.normalize(entry).replace(/\\$/, '').toLowerCase()
  const seen = new Set(freshPath.split(';').map(keyFor))
  const appended: string[] = []
  for (const entry of inherited.split(';')) {
    if (!appOwnsPath(entry, appDirectories)) continue
    const key = keyFor(entry)
    if (seen.has(key)) continue
    seen.add(key)
    appended.push(entry)
  }
  environment.PATH = [freshPath, ...appended].filter(Boolean).join(';')
})
