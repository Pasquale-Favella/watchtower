import * as Effect from 'effect/Effect'

import { ExternalEditorError } from '@/core/ports/external-editors.js'
import { type DetectedEditor, detectEditors, type EditorHost } from '@/infrastructure/external-editors/detection.js'
import { type EditorLauncher, makeExternalEditors } from '@/infrastructure/external-editors/external-editors-live.js'
import { editorLaunchArgs, isLaunchablePath } from '@/infrastructure/external-editors/launch-args.js'

import { describe, expect, it } from './support/effect.js'

/** An in-memory machine: the files that exist, the directory listings, and the environment. */
function host(
  platform: NodeJS.Platform,
  files: readonly string[],
  env: Record<string, string>,
  directories: Record<string, readonly string[]> = {},
): EditorHost & { readonly probed: string[] } {
  const probed: string[] = []
  const normalize = (path: string) => (platform === 'win32' ? path.toLowerCase() : path)
  const existing = new Set(files.map(normalize))
  return {
    platform,
    env,
    probed,
    isFile: path =>
      Effect.sync(() => {
        probed.push(path)
        return existing.has(normalize(path))
      }),
    listDirectory: path => Effect.succeed(directories[path] ?? []),
  }
}

const ids = (editors: ReadonlyArray<DetectedEditor>) => editors.map(editor => editor.id)
const commandOf = (editors: ReadonlyArray<DetectedEditor>, id: string) =>
  editors.find(editor => editor.id === id)?.command

describe('external editor detection', () => {
  it.effect('finds Windows GUI executables in program roots, behind PATH shims and in JetBrains folders', () =>
    Effect.gen(function* () {
      const machine = host(
        'win32',
        [
          'C:\\Users\\dev\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
          'C:\\Tools\\cursor\\resources\\app\\bin\\cursor.cmd',
          'C:\\Tools\\cursor\\Cursor.exe',
          'C:\\Program Files\\Sublime Text\\subl.exe',
          'C:\\Program Files\\JetBrains\\WebStorm 2025.1\\bin\\webstorm64.exe',
          'C:\\Program Files\\JetBrains\\WebStorm 2024.3\\bin\\webstorm64.exe',
          'C:\\Program Files\\Notepad++\\notepad++.exe',
          // A shim without an executable next to it is not an editor.
          'C:\\Orphan\\bin\\windsurf.cmd',
        ],
        {
          Path: 'C:\\Tools\\cursor\\resources\\app\\bin;C:\\Orphan\\bin;relative\\dir',
          LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
          ProgramFiles: 'C:\\Program Files',
        },
        { 'C:\\Program Files\\JetBrains': ['WebStorm 2024.3', 'WebStorm 2025.1', 'PhpStormish'] },
      )
      const editors = yield* detectEditors(machine)
      expect(ids(editors)).toEqual(['vscode', 'cursor', 'sublime-text', 'webstorm', 'notepad-plus-plus'])
      expect(commandOf(editors, 'cursor')).toBe('C:\\Tools\\cursor\\Cursor.exe')
      expect(commandOf(editors, 'webstorm')).toBe('C:\\Program Files\\JetBrains\\WebStorm 2025.1\\bin\\webstorm64.exe')
      expect(machine.probed.some(path => path.startsWith('relative'))).toBe(false)
      expect(editors.find(editor => editor.id === 'vscode')).toMatchObject({ label: 'VS Code', icon: 'vscode' })
    }),
  )

  it.effect('finds macOS app bundles, versioned Toolbox bundles and Xcode', () =>
    Effect.gen(function* () {
      const machine = host(
        'darwin',
        [
          '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
          '/Users/dev/Applications/Zed.app/Contents/MacOS/cli',
          '/Applications/IntelliJ IDEA 2025.1.app/Contents/MacOS/idea',
          '/Applications/Xcode.app/Contents/Developer/usr/bin/xed',
        ],
        { PATH: '/usr/bin:/bin', HOME: '/Users/dev' },
        { '/Applications': ['IntelliJ IDEA 2025.1.app', 'IntelliJ IDEA Insiders.app'] },
      )
      const editors = yield* detectEditors(machine)
      expect(ids(editors)).toEqual(['vscode', 'zed', 'intellij-idea', 'xcode'])
      expect(commandOf(editors, 'zed')).toBe('/Users/dev/Applications/Zed.app/Contents/MacOS/cli')
    }),
  )

  it.effect('prefers PATH on Linux, skips the OpenZFS zed daemon and reads JetBrains Toolbox scripts', () =>
    Effect.gen(function* () {
      const machine = host(
        'linux',
        ['/usr/sbin/zed', '/opt/editors/code', '/home/dev/.local/share/JetBrains/Toolbox/scripts/pycharm'],
        { PATH: '/usr/sbin:/opt/editors', HOME: '/home/dev' },
      )
      const editors = yield* detectEditors(machine)
      expect(ids(editors)).toEqual(['vscode', 'pycharm'])
      expect(commandOf(editors, 'vscode')).toBe('/opt/editors/code')
      // Detection only looks: Xcode and Notepad++ are never probed off their platforms.
      expect(machine.probed.some(path => path.includes('Xcode') || path.includes('notepad'))).toBe(false)
    }),
  )
})

describe('editor command lines', () => {
  it('places the cursor with each editor family syntax, one argument per value', () => {
    const path = 'C:\\My Repo\\src\\a b.ts'
    expect(editorLaunchArgs('goto', path)).toEqual([path])
    expect(editorLaunchArgs('goto', path, { line: 12, column: 4 })).toEqual(['--goto', `${path}:12:4`])
    expect(editorLaunchArgs('goto', '/repo/notes:12', { line: 3 })).toEqual(['--goto', '/repo/notes:12:3:1'])
    expect(editorLaunchArgs('path-position', '/r/x y.rs', { line: 7 })).toEqual(['/r/x y.rs:7'])
    expect(editorLaunchArgs('path-position', '/r/x.rs', { line: 7, column: 2 })).toEqual(['/r/x.rs:7:2'])
    expect(editorLaunchArgs('jetbrains', '/r/x.kt', { line: 5, column: 1 })).toEqual([
      '--line',
      '5',
      '--column',
      '0',
      '/r/x.kt',
    ])
    expect(editorLaunchArgs('xed', '/r/x.swift', { line: 9 })).toEqual(['--line', '9', '/r/x.swift'])
    expect(editorLaunchArgs('notepad-plus-plus', path, { line: 2, column: 3 })).toEqual(['-n2', '-c3', path])
  })

  it('accepts only absolute paths without control characters', () => {
    expect(isLaunchablePath('C:\\repo\\file & name.ts', 'win32')).toBe(true)
    expect(isLaunchablePath('\\\\server\\share\\file.ts', 'win32')).toBe(true)
    expect(isLaunchablePath('\\repo\\file.ts', 'win32')).toBe(false)
    expect(isLaunchablePath('-flag.ts', 'linux')).toBe(false)
    expect(isLaunchablePath('/repo/a\nb.ts', 'linux')).toBe(false)
    expect(isLaunchablePath('/repo/$(whoami).ts', 'linux')).toBe(true)
  })
})

describe('ExternalEditors service', () => {
  const vscode = '/usr/bin/code'
  const recording = (fail = false) => {
    const launches: Array<{ command: string; args: ReadonlyArray<string> }> = []
    const launch: EditorLauncher = (command, args) =>
      fail
        ? Effect.fail(new Error('spawn EACCES /private/path'))
        : Effect.sync(() => void launches.push({ command, args }))
    return { launches, launch }
  }

  it.effect('opens the detected executable with the position and caches the detection', () =>
    Effect.gen(function* () {
      const machine = host('linux', [vscode], { PATH: '/usr/bin' })
      const { launches, launch } = recording()
      const editors = yield* makeExternalEditors({ host: machine, launch })
      expect(yield* editors.list()).toEqual([{ id: 'vscode', label: 'VS Code', icon: 'vscode' }])
      const probes = machine.probed.length
      yield* editors.open('vscode', { path: '/repo/my file.ts', line: 3, column: 5 })
      expect(machine.probed.length).toBe(probes)
      expect(launches).toEqual([{ command: vscode, args: ['--goto', '/repo/my file.ts:3:5'] }])
    }),
  )

  it.effect('detects again before reporting an editor as not installed', () =>
    Effect.gen(function* () {
      const files: string[] = []
      const machine: EditorHost = {
        ...host('linux', [], { PATH: '/usr/bin' }),
        isFile: path => Effect.sync(() => files.includes(path)),
      }
      const { launches, launch } = recording()
      const editors = yield* makeExternalEditors({ host: machine, launch })
      expect(yield* editors.list()).toEqual([])
      const missing = yield* Effect.flip(editors.open('zed', { path: '/repo/a.ts' }))
      expect(missing).toBeInstanceOf(ExternalEditorError)
      expect(missing).toMatchObject({ code: 'not-installed', editor: 'zed' })
      expect(missing.message).toBe('The editor is not installed on this machine.')
      files.push('/usr/bin/zed')
      yield* editors.open('zed', { path: '/repo/a.ts', line: 1 })
      expect(launches).toEqual([{ command: '/usr/bin/zed', args: ['/repo/a.ts:1'] }])
      expect(yield* editors.list()).toHaveLength(1)
    }),
  )

  it.effect('refuses unsafe paths before detection and reports launch failures with a fixed message', () =>
    Effect.gen(function* () {
      const machine = host('linux', [vscode], { PATH: '/usr/bin' })
      const failing = recording(true)
      const editors = yield* makeExternalEditors({ host: machine, launch: failing.launch })
      const refused = yield* Effect.flip(editors.open('vscode', { path: 'relative/a.ts' }))
      expect(refused).toMatchObject({ code: 'unsupported-path' })
      expect(machine.probed).toEqual([])
      const failed = yield* Effect.flip(editors.open('vscode', { path: '/repo/a.ts' }))
      expect(failed).toMatchObject({ code: 'launch-failed', editor: 'vscode' })
      expect(failed.message).toBe('The editor could not be started.')
      expect(failed.message).not.toContain('private')
    }),
  )

  it.effect('refreshes on demand', () =>
    Effect.gen(function* () {
      const files = [vscode]
      const machine: EditorHost = {
        ...host('linux', [], { PATH: '/usr/bin' }),
        isFile: path => Effect.sync(() => files.includes(path)),
      }
      const editors = yield* makeExternalEditors({ host: machine, launch: recording().launch })
      expect(yield* editors.list()).toHaveLength(1)
      files.push('/usr/bin/subl')
      expect(yield* editors.list()).toHaveLength(1)
      expect((yield* editors.list({ refresh: true })).map(editor => editor.id)).toEqual(['vscode', 'sublime-text'])
    }),
  )
})
