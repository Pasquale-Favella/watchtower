import type { DateRange } from '@watchtower/core/domain/observations/types'
import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'
import { homedir } from 'os'
import { join } from 'path'

import { type AppConfig, resolveAppPaths } from '../config/app-config.js'
import { type AppPaths, overrideFor, platformFor } from '../config/environment.js'
import { getShortModelName } from '../pricing/models.js'
import { captureScanPricing } from '../pricing/models.js'
import {
  createSqliteSessionParser,
  discoverSqliteSessionsEffect,
  OPENCODE_FAMILY_1X,
  OPENCODE_FAMILY_2X,
  type SqliteProviderConfig,
} from './opencode-family-sqlite.js'
import { createOpenCodeFileSessionParser, discoverOpenCodeFileSessionsEffect } from './opencode-file-parser.js'
import type { ProbeRoot, Provider, ProviderScanContext, SessionParser, SessionSource } from './types.js'

const toolNameMap: Record<string, string> = {
  bash: 'Bash',
  read: 'Read',
  edit: 'Edit',
  write: 'Write',
  glob: 'Glob',
  grep: 'Grep',
  task: 'Agent',
  fetch: 'WebFetch',
  search: 'WebSearch',
  todo: 'TodoWrite',
  skill: 'Skill',
  patch: 'Patch',
}

function getDataDir(dataDir: string | undefined, paths: AppPaths): string {
  // For tests: 'opencode' is appended to this base folder.
  if (dataDir) return join(dataDir, 'opencode')

  // The exact data folder, without an 'opencode' suffix, so forks are found too (e.g. ~/.local/share/mimocode). An
  // empty value counts as unset.
  const override = overrideFor(paths, 'OPENCODE_DATA_DIR')
  if (override) return override

  // `??` on purpose: an empty XDG_DATA_HOME is used as is.
  const base = platformFor(paths).xdgDataHome ?? join(homedir(), '.local', 'share')
  return join(base, 'opencode')
}

export function getSqliteConfig(dataDir: string | undefined, paths: AppPaths): SqliteProviderConfig {
  return {
    providerName: 'opencode',
    displayName: 'OpenCode',
    dbDir: getDataDir(dataDir, paths),
    // `||`, not `??`: an empty prefix would match every *.db file.
    dbFilePrefix: overrideFor(paths, 'OPENCODE_DB_PREFIX') || 'opencode',
    // Most preferred first. 1.x stays declared because 2.x freezes its tables at the upgrade, and sessions that
    // never migrated live only there.
    generations: [OPENCODE_FAMILY_2X, OPENCODE_FAMILY_1X],
  }
}

export function createOpenCodeProvider(dataDir?: string, paths?: AppPaths): Provider<AppConfig> {
  const resolvedPaths = resolveAppPaths(paths)
  const discoverEffect = () =>
    Effect.gen(function* () {
      const resolved = yield* resolvedPaths
      const fileSessions = yield* discoverOpenCodeFileSessionsEffect(getDataDir(dataDir, resolved), 'opencode')
      const sqliteSessions = yield* discoverSqliteSessionsEffect(getSqliteConfig(dataDir, resolved))
      return [...fileSessions, ...sqliteSessions]
    })

  return {
    name: 'opencode',
    displayName: 'OpenCode',

    modelDisplayName(model: string): string {
      const stripped = model.replace(/^[^/]+\//, '')
      return getShortModelName(stripped)
    },

    toolDisplayName(rawTool: string): string {
      return toolNameMap[rawTool] ?? rawTool
    },

    // Upgraded installs keep their old JSON files beside the SQLite database, so both are read; messages are
    // deduplicated by `seenKeys`.
    probeRootsEffect(): Effect.Effect<ProbeRoot[], Error, AppConfig> {
      return Effect.map(resolvedPaths, resolved => [{ path: getDataDir(dataDir, resolved), label: 'data' }])
    },

    discoverSessionsEffect() {
      return discoverEffect()
    },

    createSessionParser(
      source: SessionSource,
      seenKeys: Set<string>,
      _dateRange?: DateRange,
      context?: ProviderScanContext,
    ): SessionParser<AppConfig> {
      const pricing = context?.pricing ?? captureScanPricing(paths)
      const json = source.path.endsWith('.json')
      return {
        parseStream: onUnparsedCall =>
          Stream.unwrap(
            Effect.map(resolvedPaths, resolved =>
              (json
                ? createOpenCodeFileSessionParser(
                    source,
                    seenKeys,
                    getDataDir(dataDir, resolved),
                    'opencode',
                    pricing,
                    context,
                  )
                : createSqliteSessionParser(
                    source,
                    seenKeys,
                    getSqliteConfig(dataDir, resolved),
                    resolved,
                    pricing,
                    context,
                  )
              ).parseStream(onUnparsedCall),
            ),
          ),
      }
    },
  }
}

export const opencode = createOpenCodeProvider()
