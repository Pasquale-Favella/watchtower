import { posix, win32 } from 'node:path'

import type { ExternalEditor } from '@watchtower/shared/schemas/external-editors'
import * as Effect from 'effect/Effect'

import { EDITOR_CATALOG, type EditorDefinition, type EditorLaunchStyle } from './catalog.js'

/**
 * What detection may ask of the machine: environment values and read-only file lookups. It never starts a process,
 * so probing an editor cannot launch it. Tests pass an in-memory host for each platform.
 */
export interface EditorHost {
  readonly platform: NodeJS.Platform
  /** Environment values by name; Windows names are matched without regard to case. */
  readonly env: Readonly<Record<string, string | undefined>>
  /** True for an existing regular file; any lookup failure reads as false. */
  readonly isFile: (path: string) => Effect.Effect<boolean>
  /** The entry names of a directory; a missing or unreadable directory reads as empty. */
  readonly listDirectory: (path: string) => Effect.Effect<ReadonlyArray<string>>
}

/** A detected editor with the executable that opens it. */
export interface DetectedEditor extends ExternalEditor {
  readonly command: string
  readonly style: EditorLaunchStyle
}

function envValue(host: EditorHost, name: string): string | undefined {
  if (host.platform !== 'win32') return host.env[name] || undefined
  const key = Object.keys(host.env).find(candidate => candidate.toLowerCase() === name.toLowerCase())
  return (key === undefined ? undefined : host.env[key]) || undefined
}

function pathDirectories(host: EditorHost): string[] {
  const separator = host.platform === 'win32' ? ';' : ':'
  return (envValue(host, 'PATH') ?? '')
    .split(separator)
    .map(entry => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(entry => entry !== '' && (host.platform === 'win32' ? win32 : posix).isAbsolute(entry))
}

/** Candidates are checked in order and the first existing file wins. */
type Candidate = string | (() => Effect.Effect<ReadonlyArray<string>>)

const firstFile = Effect.fnUntraced(function* (host: EditorHost, candidates: ReadonlyArray<Candidate>) {
  for (const candidate of candidates) {
    const paths = typeof candidate === 'string' ? [candidate] : yield* candidate()
    for (const path of paths) if (yield* host.isFile(path)) return path
  }
  return undefined
})

/** OpenZFS installs its event daemon as `zed` in an sbin directory; that is never the editor. */
function isSystemDaemonDirectory(directory: string): boolean {
  return /(^|\/)sbin$/.test(directory.replace(/\/+$/, ''))
}

function posixCandidates(host: EditorHost, editor: EditorDefinition): Candidate[] {
  const home = envValue(host, 'HOME')
  const directories = pathDirectories(host).filter(directory => !isSystemDaemonDirectory(directory))
  const extra =
    host.platform === 'linux'
      ? [...(home ? [posix.join(home, '.local/bin')] : []), '/usr/local/bin', '/usr/bin', '/snap/bin']
      : ['/usr/local/bin', '/opt/homebrew/bin']
  const names =
    editor.style === 'jetbrains' && host.platform === 'linux'
      ? [...editor.commands, ...editor.commands.map(name => `${name}.sh`)]
      : editor.commands
  const searched = [...new Set([...directories, ...extra])]
  const candidates: Candidate[] = names.flatMap(name => searched.map(directory => posix.join(directory, name)))
  if (host.platform === 'darwin' && editor.mac) {
    const mac = editor.mac
    const roots = [...(home ? [posix.join(home, 'Applications')] : []), '/Applications']
    candidates.push(
      ...roots.flatMap(root => mac.bundles.map(bundle => posix.join(root, `${bundle}.app`, mac.launcher))),
      // JetBrains Toolbox may append a version to the bundle name (`WebStorm 2025.1.app`).
      ...(editor.jetbrains ? roots.map(root => () => versionedBundles(host, root, mac.bundles, mac.launcher)) : []),
    )
  }
  if (editor.style === 'jetbrains') {
    const dataHome = envValue(host, 'XDG_DATA_HOME') ?? (home ? posix.join(home, '.local/share') : undefined)
    const toolbox =
      host.platform === 'darwin'
        ? home && posix.join(home, 'Library/Application Support/JetBrains/Toolbox/scripts')
        : dataHome && posix.join(dataHome, 'JetBrains/Toolbox/scripts')
    if (toolbox) candidates.push(...editor.commands.map(name => posix.join(toolbox, name)))
  }
  return candidates
}

const versionedBundles = Effect.fnUntraced(function* (
  host: EditorHost,
  root: string,
  bundles: readonly string[],
  launcher: string,
) {
  const entries = yield* host.listDirectory(root)
  return entries
    .filter(entry => bundles.some(bundle => isVersionedBundle(entry, bundle)))
    .sort()
    .reverse()
    .map(entry => posix.join(root, entry, launcher))
})

/** `WebStorm 2025.1.app` for `WebStorm`, but not `WebStorm Insiders.app`. */
function isVersionedBundle(entry: string, bundle: string): boolean {
  if (!entry.startsWith(`${bundle} `) || !entry.endsWith('.app')) return false
  return /^\d[\d.]*$/.test(entry.slice(bundle.length + 1, -'.app'.length))
}

function windowsRoots(host: EditorHost): string[] {
  const local = envValue(host, 'LOCALAPPDATA')
  return [
    ...new Set(
      [
        local && win32.join(local, 'Programs'),
        envValue(host, 'ProgramFiles'),
        envValue(host, 'ProgramW6432'),
        envValue(host, 'ProgramFiles(x86)'),
      ].filter((root): root is string => !!root),
    ),
  ]
}

/**
 * Windows launches the editor's own executable: the `.cmd` shims on PATH need a shell, and Watchtower never starts
 * one. A shim in `<install>\\bin` or `<install>\\resources\\app\\bin` leads back to the executable beside it.
 */
function windowsCandidates(host: EditorHost, editor: EditorDefinition): Candidate[] {
  const candidates: Candidate[] = []
  const directories = pathDirectories(host)
  const executables =
    editor.style === 'jetbrains' ? editor.commands.flatMap(name => [`${name}64`, name]) : editor.commands
  for (const directory of directories) {
    candidates.push(...executables.map(name => win32.join(directory, `${name}.exe`)))
    const windows = editor.windows
    if (windows)
      candidates.push(() =>
        Effect.gen(function* () {
          const shims = editor.commands.map(name => win32.join(directory, `${name}.cmd`))
          const shim = yield* firstFile(host, shims)
          if (shim === undefined) return []
          return [
            win32.join(directory, '..', windows.executable),
            win32.join(directory, '..', '..', '..', windows.executable),
          ]
        }),
      )
  }
  const roots = windowsRoots(host)
  if (editor.windows) {
    const windows = editor.windows
    candidates.push(
      ...roots.flatMap(root => windows.folders.map(folder => win32.join(root, folder, windows.executable))),
    )
  }
  if (editor.jetbrains) {
    const folders = editor.jetbrains.folders
    const command = editor.commands[0] ?? ''
    for (const parent of roots.flatMap(root => [root, win32.join(root, 'JetBrains')]))
      candidates.push(() =>
        Effect.map(host.listDirectory(parent), entries =>
          entries
            .filter(entry => folders.some(folder => entry === folder || entry.startsWith(`${folder} `)))
            .sort()
            .reverse()
            .flatMap(entry => [
              win32.join(parent, entry, 'bin', `${command}64.exe`),
              win32.join(parent, entry, 'bin', `${command}.exe`),
            ]),
        ),
      )
  }
  return candidates
}

/** Finds the executable for one editor, or undefined when it is not installed. */
export const locateEditor = Effect.fnUntraced(function* (host: EditorHost, editor: EditorDefinition) {
  if (editor.platforms && !editor.platforms.includes(host.platform)) return undefined
  const candidates = host.platform === 'win32' ? windowsCandidates(host, editor) : posixCandidates(host, editor)
  return yield* firstFile(host, candidates)
})

/** Every installed editor in catalog order. Lookups only: nothing is started. */
export const detectEditors = Effect.fn('ExternalEditors.detect')(function* (
  host: EditorHost,
  catalog: readonly EditorDefinition[] = EDITOR_CATALOG,
) {
  const located = yield* Effect.forEach(catalog, editor => locateEditor(host, editor), { concurrency: 4 })
  return catalog.flatMap((editor, index): DetectedEditor[] => {
    const command = located[index]
    return command === undefined
      ? []
      : [{ id: editor.id, label: editor.label, icon: editor.icon, style: editor.style, command }]
  })
})
