import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { HarnessSpec } from './types.js'

/**
 * The bin entry comes from the package's `package.json` `bin` map, never guessed. Null when the package or its bin
 * entry is missing under appRoot.
 */
export function resolveBundledEntry(spec: HarnessSpec, appRoot: string): string | null {
  const bundled = spec.bundled
  if (!bundled) return null

  const pkgDir = join(appRoot, 'node_modules', ...bundled.package.split('/'))
  const pkgPath = join(pkgDir, 'package.json')
  if (!existsSync(pkgPath)) return null

  let bin: unknown
  try {
    bin = (JSON.parse(readFileSync(pkgPath, 'utf8')) as { bin?: unknown }).bin
  } catch {
    return null
  }

  const binPath =
    typeof bin === 'string'
      ? bin
      : bin !== null && typeof bin === 'object'
        ? (bin as Record<string, string>)[bundled.bin]
        : undefined
  if (typeof binPath !== 'string' || !binPath) return null

  const entry = join(pkgDir, binPath)
  return existsSync(entry) ? entry : null
}
