import type { ExternalEditorIcon, ExternalEditorId } from '@watchtower/shared/schemas/external-editors'

/**
 * - `goto` (VS Code and forks): `--goto path:line:column`
 * - `path-position` (Zed, Sublime Text): `path:line:column`
 * - `jetbrains`: `--line L --column C path`, with a 0-based column
 * - `xed`: `--line L path`
 * - `notepad-plus-plus`: `-nL -cC path`
 */
export type EditorLaunchStyle = 'goto' | 'path-position' | 'jetbrains' | 'xed' | 'notepad-plus-plus'

export interface EditorDefinition {
  readonly id: ExternalEditorId
  readonly label: string
  readonly icon: ExternalEditorIcon
  readonly style: EditorLaunchStyle
  /** In preference order. */
  readonly commands: readonly string[]
  /** Bundle names under `/Applications` and `~/Applications`; the launcher is inside `<bundle>.app`. */
  readonly mac?: { readonly bundles: readonly string[]; readonly launcher: string }
  /** Folders are relative to the program roots. */
  readonly windows?: {
    readonly folders: readonly string[]
    readonly executable: string
  }
  /** Folder prefixes: the version follows (`IntelliJ IDEA 2025.1`). */
  readonly jetbrains?: { readonly folders: readonly string[] }
  readonly platforms?: readonly NodeJS.Platform[]
}

function codeFork(
  id: ExternalEditorId,
  label: string,
  icon: ExternalEditorIcon,
  command: string,
  bundle: string,
  folders: readonly string[],
  executable: string,
): EditorDefinition {
  return {
    id,
    label,
    icon,
    style: 'goto',
    commands: [command],
    mac: { bundles: [bundle], launcher: `Contents/Resources/app/bin/${command}` },
    windows: { folders, executable },
  }
}

function jetbrains(
  id: ExternalEditorId,
  label: string,
  icon: ExternalEditorIcon,
  command: string,
  folders: readonly string[],
): EditorDefinition {
  return {
    id,
    label,
    icon,
    style: 'jetbrains',
    commands: [command],
    mac: { bundles: folders, launcher: `Contents/MacOS/${command}` },
    jetbrains: { folders },
  }
}

/** In the order a first open prefers them. */
export const EDITOR_CATALOG: readonly EditorDefinition[] = [
  codeFork('vscode', 'VS Code', 'vscode', 'code', 'Visual Studio Code', ['Microsoft VS Code'], 'Code.exe'),
  codeFork('cursor', 'Cursor', 'cursor', 'cursor', 'Cursor', ['cursor', 'Cursor'], 'Cursor.exe'),
  codeFork('windsurf', 'Windsurf', 'windsurf', 'windsurf', 'Windsurf', ['Windsurf'], 'Windsurf.exe'),
  codeFork(
    'vscode-insiders',
    'VS Code Insiders',
    'vscode-insiders',
    'code-insiders',
    'Visual Studio Code - Insiders',
    ['Microsoft VS Code Insiders'],
    'Code - Insiders.exe',
  ),
  codeFork('vscodium', 'VSCodium', 'vscodium', 'codium', 'VSCodium', ['VSCodium'], 'VSCodium.exe'),
  {
    id: 'zed',
    label: 'Zed',
    icon: 'zed',
    style: 'path-position',
    // Linux packages name the CLI zeditor because OpenZFS owns `zed`.
    commands: ['zeditor', 'zed'],
    mac: { bundles: ['Zed'], launcher: 'Contents/MacOS/cli' },
    windows: { folders: ['Zed'], executable: 'Zed.exe' },
  },
  {
    id: 'sublime-text',
    label: 'Sublime Text',
    icon: 'sublime-text',
    style: 'path-position',
    commands: ['subl'],
    mac: { bundles: ['Sublime Text'], launcher: 'Contents/SharedSupport/bin/subl' },
    windows: { folders: ['Sublime Text', 'Sublime Text 4', 'Sublime Text 3'], executable: 'subl.exe' },
  },
  jetbrains('intellij-idea', 'IntelliJ IDEA', 'intellij-idea', 'idea', [
    'IntelliJ IDEA',
    'IntelliJ IDEA Ultimate',
    'IntelliJ IDEA Community Edition',
    'IntelliJ IDEA CE',
  ]),
  jetbrains('webstorm', 'WebStorm', 'webstorm', 'webstorm', ['WebStorm']),
  jetbrains('pycharm', 'PyCharm', 'pycharm', 'pycharm', [
    'PyCharm',
    'PyCharm Professional Edition',
    'PyCharm Community Edition',
    'PyCharm CE',
  ]),
  jetbrains('goland', 'GoLand', 'goland', 'goland', ['GoLand']),
  jetbrains('phpstorm', 'PhpStorm', 'phpstorm', 'phpstorm', ['PhpStorm']),
  jetbrains('rider', 'Rider', 'rider', 'rider', ['Rider', 'JetBrains Rider']),
  jetbrains('clion', 'CLion', 'clion', 'clion', ['CLion']),
  jetbrains('rubymine', 'RubyMine', 'rubymine', 'rubymine', ['RubyMine']),
  jetbrains('rustrover', 'RustRover', 'jetbrains', 'rustrover', ['RustRover']),
  jetbrains('datagrip', 'DataGrip', 'datagrip', 'datagrip', ['DataGrip']),
  {
    id: 'xcode',
    label: 'Xcode',
    icon: 'xcode',
    style: 'xed',
    commands: [],
    mac: { bundles: ['Xcode'], launcher: 'Contents/Developer/usr/bin/xed' },
    platforms: ['darwin'],
  },
  {
    id: 'notepad-plus-plus',
    label: 'Notepad++',
    icon: 'notepad-plus-plus',
    style: 'notepad-plus-plus',
    commands: ['notepad++'],
    windows: { folders: ['Notepad++'], executable: 'notepad++.exe' },
    platforms: ['win32'],
  },
]
