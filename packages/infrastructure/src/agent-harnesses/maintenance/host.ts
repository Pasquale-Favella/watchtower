import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve, win32 } from 'node:path'

import { executablePathEnv, which } from '../../process/executable.js'

/** The filesystem and process facts Harness Maintenance reads, injectable for tests. */
export interface MaintenanceHost {
  readonly platform: NodeJS.Platform
  readonly env: Readonly<Record<string, string | undefined>>
  readonly homeDir: string
  /** PATH lookup of a bare command name. */
  readonly which: (command: string) => string | null
  /** Symlinks followed; the input when it cannot be resolved. */
  readonly realpath: (path: string) => string
  readonly exists: (path: string) => boolean
  /** A configuration file, without its byte order mark; null when it cannot be read. */
  readonly readText: (path: string) => string | null
  /** File names in a folder; empty when it cannot be read. */
  readonly listDir: (path: string) => readonly string[]
  /** A small command shim, read without executing it. */
  readonly readShim: (path: string) => string | null
  /** `version` of the nearest `package.json` at or above `path`, for bundled ACP servers. */
  readonly packageVersion: (path: string) => string | null
}

function readShim(path: string): string | null {
  try {
    const fd = openSync(path, 'r')
    try {
      const bytes = Buffer.alloc(8_193)
      const length = readSync(fd, bytes, 0, bytes.length, 0)
      return length < bytes.length ? bytes.toString('utf8', 0, length) : null
    } finally {
      closeSync(fd)
    }
  } catch {
    return null
  }
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8').replace(/^\u{FEFF}/u, '')
  } catch {
    return null
  }
}

function listDir(path: string): readonly string[] {
  try {
    return readdirSync(path)
  } catch {
    return []
  }
}

// Both shapes npm writes: a script run by node, and a native executable run directly.
const NODE_SHIM =
  /(?:^|&)[ \t]*@?(?:"%_prog%"|"?node(?:\.exe)?"|"%~dp0[\\/]?node\.exe")[ \t]+"%(?:dp0%|~dp0)[\\/]?([^"%!\r\n]+)"[ \t]+%\*[ \t]*\r?$/im
const EXECUTABLE_SHIM = /^[ \t]*@?"%(?:dp0%|~dp0)[\\/]?([^"%!\r\n]+\.exe)"[ \t]+%\*[ \t]*\r?$/im

/** Gets the target of an npm-style Windows shim without executing it. */
export function resolveShimTarget(path: string, host: MaintenanceHost): string | null {
  if (host.platform !== 'win32' || !/\.(?:cmd|bat)$/i.test(path)) return null
  const shim = host.readShim(path) ?? ''
  const target = (NODE_SHIM.exec(shim) ?? EXECUTABLE_SHIM.exec(shim))?.[1]
  if (!target || win32.isAbsolute(target)) return null
  const candidate = win32.resolve(win32.dirname(path), target)
  return host.exists(candidate) ? host.realpath(candidate) : null
}

function nearestPackageVersion(path: string): string | null {
  for (let dir = dirname(path), depth = 0; depth < 6; dir = dirname(dir), depth++) {
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest)) {
      try {
        const version = (JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown }).version
        return typeof version === 'string' ? version : null
      } catch {
        return null
      }
    }
    if (dirname(dir) === dir) break
  }
  return null
}

export function liveMaintenanceHost(): MaintenanceHost {
  return {
    platform: process.platform,
    env: process.env,
    homeDir: homedir(),
    which: command => {
      const found = which(command, executablePathEnv())
      return found === null ? null : resolve(found)
    },
    realpath: path => {
      try {
        return realpathSync(path)
      } catch {
        return path
      }
    },
    exists: path => existsSync(path),
    readText,
    listDir,
    readShim,
    packageVersion: nearestPackageVersion,
  }
}
