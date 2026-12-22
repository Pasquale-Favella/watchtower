import { readFileSync, statSync } from 'node:fs'
import { win32 } from 'node:path'

import { which } from '../../../process/executable.js'

/**
 * The SDK spawns without a shell, so npm's Windows shims cannot be used directly. The package ships the real binary
 * and a JavaScript entry next to the shim; the SDK accepts both.
 */
const WINDOWS_SHIM_EXTENSIONS: ReadonlySet<string> = new Set(['.cmd', '.bat', '.ps1'])

const NPM_PACKAGE_ENTRY_CANDIDATES = [
  ['node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'],
  ['node_modules', '@anthropic-ai', 'claude-code', 'cli.js'],
] as const

const isExistingFile = (path: string): boolean => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

const readShim = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

/** npm and pnpm shims put their own directory (`%dp0%` or `%~dp0`) in front of the package entry. */
const shimTarget = (shim: string, contents: string): string | undefined => {
  const relative = /%(?:dp0%|~dp0)[\\/]([^"\r\n]+)/i.exec(contents)?.[1]?.trim()
  return relative === undefined ? undefined : win32.join(win32.dirname(shim), relative)
}

/**
 * Using the installed CLI makes the reported models match the Claude Code the user runs. Undefined keeps the SDK's
 * bundled CLI.
 */
export function resolveInstalledClaudeExecutable(
  platform: NodeJS.Platform = process.platform,
  commandExists: (command: string) => string | null = which,
  fileExists: (path: string) => boolean = isExistingFile,
  readCommand: (path: string) => string | undefined = readShim,
  binaryOverride?: string,
): string | undefined {
  const resolved = binaryOverride ?? commandExists('claude')
  if (!resolved) return undefined
  if (platform !== 'win32') return resolved
  if (!WINDOWS_SHIM_EXTENSIONS.has(win32.extname(resolved).toLowerCase())) return resolved
  const launched = readCommand(resolved)
  const target = launched === undefined ? undefined : shimTarget(resolved, launched)
  if (target !== undefined && fileExists(target)) return target
  const shimDirectory = win32.dirname(resolved)
  for (const entrySegments of NPM_PACKAGE_ENTRY_CANDIDATES) {
    const candidate = win32.join(shimDirectory, ...entrySegments)
    if (fileExists(candidate)) return candidate
  }
  // An unreadable shim would make the SDK fail to spawn, so the bundled CLI stays in use.
  return undefined
}
