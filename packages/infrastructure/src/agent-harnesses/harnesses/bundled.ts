import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { HarnessSpec } from './types.js'

/**
 * Bundled-harness resolution: a spec whose ACP server ships inside the app's
 * own install (the `bundled` field — e.g. `@agentclientprotocol/codex-acp`,
 * which embeds the Codex engine) is resolved from the `node_modules` of
 * appRoot or of a directory above it, like Node resolves a package (a
 * workspace checkout hoists dependencies to its root), instead of PATH, so no global install is required. The bin entry is read
 * from the package's `package.json` `bin` map (the source of truth), never
 * guessed. Pure over `appRoot` — testable without any real install.
 */

/** Resolve the absolute JS entry for a spec's bundled ACP server, or null
 *  when the package (or its bin entry) is not present under appRoot. */
export function resolveBundledEntry(spec: HarnessSpec, appRoot: string): string | null {
  const bundled = spec.bundled
  if (!bundled) return null

  const pkgDir = findPackageDirectory(appRoot, bundled.package)
  if (pkgDir === null) return null
  const pkgPath = join(pkgDir, 'package.json')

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

/** The nearest `node_modules/<name>` holding a package.json, from `from` up to the filesystem root. */
function findPackageDirectory(from: string, name: string): string | null {
  for (let directory = from; ; directory = dirname(directory)) {
    const candidate = join(directory, 'node_modules', ...name.split('/'))
    if (existsSync(join(candidate, 'package.json'))) return candidate
    if (dirname(directory) === directory) return null
  }
}
