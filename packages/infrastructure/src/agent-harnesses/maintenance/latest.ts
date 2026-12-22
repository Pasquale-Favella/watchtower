import * as Effect from 'effect/Effect'

import type { MaintenanceHost } from './host.js'
import { firstLine, type LatestLookup, probeCommand } from './installation.js'
import {
  type OutdatedAnswer,
  parseBrewInfo,
  parseBunOutdated,
  parseChocolateySearch,
  parseNpmView,
  parseOutdatedJson,
  parseYarnInfo,
} from './latest-parsers.js'
import { probeMaintenanceCommand } from './launcher.js'
import { fetchRelease } from './native-release.js'
import { parseVersion } from './versions.js'

/** The cache key for one lookup: who answers, where it is installed and what is asked. */
export function latestCacheKey(lookup: LatestLookup): string | null {
  switch (lookup._tag) {
    case 'npm':
      return ['npm', lookup.prefix, lookup.packageName].join('\0')
    case 'bun':
      return ['bun', lookup.bunInstall, lookup.packageName].join('\0')
    case 'pnpm':
    case 'yarn':
    case 'registry':
    case 'chocolatey':
      return [lookup._tag, lookup.packageName].join('\0')
    case 'brew':
      return ['brew', lookup.brew, lookup.kind, lookup.name].join('\0')
    case 'mise':
      return ['mise', lookup.mise, lookup.tool].join('\0')
    case 'release':
      return ['release', lookup.url].join('\0')
    case 'none':
      return null
  }
}

/** The `latest` tag through the user's npm, which owns the registry, proxy and sign-in configuration. */
const viewRegistryVersion = Effect.fn('viewRegistryVersion')(function* (packageName: string, host: MaintenanceHost) {
  const output = yield* probeCommand(host, 'npm', ['view', '--global', '--json', `${packageName}@latest`, 'version'])
  return output === null ? null : parseNpmView(output)
})

/**
 * Asks the owner of the installation for the latest version. pnpm, bun and Yarn fall back to the registry when they
 * have no answer. `currentVersion` answers when a manager reports nothing newer. Null means unknown.
 */
export const lookupLatestVersion = Effect.fn('lookupLatestVersion')(function* (
  lookup: LatestLookup,
  currentVersion: string | null,
  host: MaintenanceHost,
) {
  const fromOutdated = (answer: OutdatedAnswer, exitCode: number) => {
    // npm and pnpm outdated exit 1 when something is outdated.
    if (answer._tag === 'newer' && (exitCode === 0 || exitCode === 1)) return parseVersion(answer.version)
    return answer._tag === 'current' && exitCode === 0 ? currentVersion : null
  }
  switch (lookup._tag) {
    case 'npm': {
      const { packageName, prefix } = lookup
      const args = ['outdated', '-g', '--prefix', prefix, '--json', packageName]
      const result = yield* probeMaintenanceCommand(host, 'npm', args)
      return result && fromOutdated(parseOutdatedJson(result.stdout, packageName), result.exitCode)
    }
    case 'pnpm': {
      const { packageName } = lookup
      const args = ['outdated', '-g', '--reporter=silent', '--format', 'json', packageName]
      const result = yield* probeMaintenanceCommand(host, 'pnpm', args)
      const version = result && fromOutdated(parseOutdatedJson(result.stdout, packageName), result.exitCode)
      return version ?? (yield* viewRegistryVersion(packageName, host))
    }
    case 'bun': {
      const { packageName, bunInstall } = lookup
      // Colour splits versions with escape codes.
      const env = { FORCE_COLOR: '0', BUN_INSTALL: bunInstall }
      const output = yield* probeCommand(host, 'bun', ['outdated', '-g', packageName], { env })
      // A missing row reads the same whether bun is current or its registry failed.
      const version = output === null ? null : fromOutdated(parseBunOutdated(output, packageName), 0)
      return version ?? (yield* viewRegistryVersion(packageName, host))
    }
    case 'yarn': {
      // Yarn Classic's global list only reports installed versions. `info` reads its registry metadata.
      const output = yield* probeCommand(host, 'yarn', ['info', lookup.packageName, 'version', '--json'])
      const version = output === null ? null : parseYarnInfo(output)
      return version ?? (yield* viewRegistryVersion(lookup.packageName, host))
    }
    case 'registry':
      return yield* viewRegistryVersion(lookup.packageName, host)
    case 'brew': {
      const args = ['info', '--json=v2', ...(lookup.kind === 'cask' ? ['--cask'] : []), lookup.name]
      const output = yield* probeCommand(host, lookup.brew, args)
      const version = output === null ? null : parseBrewInfo(output, lookup.kind)
      return version && parseVersion(version)
    }
    case 'mise': {
      const output = yield* probeCommand(host, lookup.mise, ['latest', lookup.tool])
      return parseVersion(firstLine(output ?? '') ?? '')
    }
    case 'chocolatey': {
      const args = ['search', lookup.packageName, '--exact', '--limit-output']
      const output = yield* probeCommand(host, 'choco', args)
      return output === null ? null : parseChocolateySearch(output, lookup.packageName)
    }
    case 'release':
      return yield* fetchRelease(lookup.url, lookup.format)
    case 'none':
      return null
  }
})
