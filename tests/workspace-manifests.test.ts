import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { expect, it } from 'vitest'
import { parse } from 'yaml'

const repository = fileURLToPath(new URL('..', import.meta.url))
const workspace = parse(readFileSync(join(repository, 'pnpm-workspace.yaml'), 'utf8')) as {
  catalog: Record<string, string>
}
const manifests = [
  '.',
  ...['apps', 'packages'].flatMap(group =>
    readdirSync(join(repository, group), { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => `${group}/${entry.name}`),
  ),
].map(directory => ({
  directory,
  manifest: JSON.parse(readFileSync(join(repository, directory, 'package.json'), 'utf8')) as Record<
    string,
    Record<string, string> | undefined
  >,
}))

/**
 * electron-builder reads the updater's version straight from the desktop manifest and does not resolve the catalog
 * protocol.
 */
const PACKAGING_PINS = new Set(['apps/desktop:electron-updater'])

/** Apps included: the desktop app builds the server's bundle. */
const internalPackages = new Set(manifests.map(({ manifest }) => String(manifest.name)))

it('takes every external version from the workspace catalog and every internal package from the workspace', () => {
  const stray: string[] = []
  for (const { directory, manifest } of manifests) {
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const [name, spec] of Object.entries(manifest[field] ?? {})) {
        const expected = name.startsWith('@watchtower/') || internalPackages.has(name) ? 'workspace:*' : 'catalog:'
        if (PACKAGING_PINS.has(`${directory}:${name}`)) {
          if (spec !== workspace.catalog[name])
            stray.push(`${directory} ${field} ${name}: ${spec} is not the catalog's`)
        } else if (spec !== expected && !(field === 'peerDependencies' && name in workspace.catalog)) {
          stray.push(`${directory} ${field} ${name}: ${spec}`)
        }
      }
    }
  }
  expect(stray).toEqual([])
})

it('packages every runtime library the server bundle leaves external (ADR 0060)', () => {
  const manifestOf = (directory: string) => manifests.find(entry => entry.directory === directory)?.manifest ?? {}
  // electron-builder packages only the desktop manifest's dependencies, so every server dependency the bundle does not
  // contain must be one of them. Libraries bundled only to start faster count too: the package carries their licence.
  const desktop = manifestOf('apps/desktop').dependencies ?? {}
  const missing = Object.keys(manifestOf('apps/server').dependencies ?? {}).filter(
    name => !(name === 'effect' || name.startsWith('@effect/') || name.startsWith('@watchtower/') || name in desktop),
  )
  expect(missing).toEqual([])
})
