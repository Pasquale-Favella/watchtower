import { posix, win32 } from 'node:path'

import type { EditorPosition } from '@watchtower/shared/schemas/external-editors'

import type { EditorLaunchStyle } from './catalog.js'

/**
 * The argv after the executable that opens `path` at `position`. Each value is one argument: the process starts without
 * a shell, so a space or a shell character in the path is data, never syntax.
 */
export function editorLaunchArgs(style: EditorLaunchStyle, path: string, position: EditorPosition = {}): string[] {
  const { line, column } = position
  if (line === undefined) return [path]
  switch (style) {
    case 'goto':
      // VS Code reads the last two numeric segments as the position, so a name such as `notes:12` stays the path.
      return ['--goto', `${path}:${line}:${column ?? 1}`]
    case 'path-position':
      return [`${path}:${line}${column === undefined ? '' : `:${column}`}`]
    case 'jetbrains':
      // JetBrains IDEs count `--column` from 0.
      return ['--line', String(line), ...(column === undefined ? [] : ['--column', String(column - 1)]), path]
    case 'xed':
      return ['--line', String(line), path]
    case 'notepad-plus-plus':
      return [`-n${line}`, ...(column === undefined ? [] : [`-c${column}`]), path]
  }
}

function hasControlCharacter(path: string): boolean {
  for (const character of path) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/**
 * An editor receives an absolute path without control characters. Anything else could read as an option (a leading
 * `-`) or split a Windows command line, so it is refused before any process starts.
 */
export function isLaunchablePath(path: string, platform: NodeJS.Platform): boolean {
  if (hasControlCharacter(path)) return false
  if (platform !== 'win32') return posix.isAbsolute(path)
  // A drive path (C:\repo) or a UNC share (\\server\share\repo); a rooted \repo depends on the current drive.
  return win32.isAbsolute(path) && /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/.test(path)
}
