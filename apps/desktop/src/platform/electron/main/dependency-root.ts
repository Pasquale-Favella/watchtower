import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * The directory whose `node_modules` holds bundled harnesses: the app archive when packaged, the pnpm workspace root in
 * development (`nodeLinker: hoisted`, ADR 0058).
 */
export function dependencyRoot(
  appPath: string,
  packaged: boolean,
  exists: (path: string) => boolean = existsSync,
): string {
  if (packaged) return appPath
  for (let directory = appPath; ; directory = dirname(directory)) {
    if (exists(join(directory, 'pnpm-workspace.yaml'))) return directory
    if (dirname(directory) === directory) return appPath
  }
}
