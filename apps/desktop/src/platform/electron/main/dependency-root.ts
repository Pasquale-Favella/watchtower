import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * The directory whose `node_modules` holds the app's installed dependencies, where bundled harnesses are resolved
 * and recognized. A packaged app carries them in its own archive. A development checkout installs them once at the
 * pnpm workspace root, above `apps/desktop` (`nodeLinker: hoisted`, ADR 0058).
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
