import { accessSync, constants, existsSync } from 'node:fs'
import { delimiter as pathDelimiter, join } from 'node:path'

/** Windows worker environments retain key casing and have case-sensitive property access. */
export function executablePathEnv(
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== 'win32') return environment.PATH ?? ''
  return environment.PATH ?? Object.entries(environment).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? ''
}

/** Windows has no execute bit, so there it only checks that the file exists. */
export function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function which(
  cmd: string,
  pathEnv: string = executablePathEnv(),
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (/[/\\]/.test(cmd)) return null
  const dirs = pathEnv.split(pathDelimiter).filter(Boolean)
  // npm's extensionless shims are POSIX shell scripts, so Windows launchers come first.
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, cmd + ext)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

/**
 * npm-global CLIs on Windows are `.cmd` shims that Node's shell-less `spawn` cannot execute (ENOENT), so they go
 * through `cmd.exe /c`. cmd interprets the rest of the line: args with spaces or metacharacters (`& | ^ % <>`)
 * would be mis-parsed, so keep them single tokens.
 */
export function platformSpawnCommand(
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform,
): { command: string; args: string[] } {
  if (platform !== 'win32' || command.toLowerCase().endsWith('.exe')) {
    return { command, args: [...args] }
  }
  return { command: 'cmd.exe', args: ['/c', command, ...args] }
}
