import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'
import { homedir } from 'os'
import { join } from 'path'

import type { DateRange } from '@/core/domain/observations/types.js'
import { type AppConfig, resolveAppPaths } from '@/infrastructure/config/app-config.js'
import { type AppPaths, platformFor } from '@/infrastructure/config/environment.js'
import { captureScanPricing } from '@/infrastructure/pricing/models.js'
import {
  createSqliteSessionParser,
  discoverSqliteSessionsEffect,
  OPENCODE_FAMILY_1X,
  type SqliteProviderConfig,
} from '@/infrastructure/provider-adapters/opencode-family-sqlite.js'
import type {
  Provider,
  ProviderScanContext,
  SessionParser,
  SessionSource,
} from '@/infrastructure/provider-adapters/types.js'
import {
  createClineParser,
  discoverClineTaskCandidatesEffect,
} from '@/infrastructure/provider-adapters/vscode-cline-parser.js'

const EXTENSION_ID = 'kilocode.kilo-code'
const PROVIDER_NAME = 'kilo-code'

/// Exported as kilo-code's own declaration of which schema generations it may
/// be read as. Deliberately 1.x only: naming no 2.x table here is the opt-out
/// that keeps kilo-code outside OpenCode's migration (ADR 0006).
export function getSqliteConfig(paths: AppPaths): SqliteProviderConfig {
  const base = platformFor(paths).xdgDataHome ?? join(homedir(), '.local', 'share')
  return {
    providerName: PROVIDER_NAME,
    displayName: 'KiloCode',
    dbDir: join(base, 'kilo'),
    dbFilePrefix: 'kilo',
    // kilo-code writes the 1.x tables and nothing else, so it declares 1.x and
    // only 1.x. Naming no 2.x table here is the whole opt-out: the shared
    // reader resolves whatever this list contains, so OpenCode shipping, adding
    // or renaming a 2.x table cannot route a kilo DB into a 2.x read. A kilo
    // migration to a differently-named pair becomes its own declaration.
    generations: [OPENCODE_FAMILY_1X],
  }
}

export function createKiloCodeProvider(overrideDir?: string | string[], paths?: AppPaths): Provider<AppConfig> {
  const sqliteConfig = Effect.map(resolveAppPaths(paths), getSqliteConfig)
  const discoverEffect = () =>
    Effect.gen(function* () {
      const [candidates, dbSessions] = yield* Effect.all(
        [
          discoverClineTaskCandidatesEffect(EXTENSION_ID, PROVIDER_NAME, 'KiloCode', overrideDir),
          Effect.flatMap(sqliteConfig, discoverSqliteSessionsEffect),
        ],
        { concurrency: 'unbounded' },
      )
      return [...candidates.map(candidate => candidate.source), ...dbSessions]
    })

  return {
    name: PROVIDER_NAME,
    displayName: 'KiloCode',

    modelDisplayName(model: string): string {
      return model
    },

    toolDisplayName(rawTool: string): string {
      return rawTool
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
      if (source.path.includes('.db:')) {
        return {
          parseStream: onUnparsedCall =>
            Stream.unwrap(
              Effect.map(sqliteConfig, config =>
                createSqliteSessionParser(source, seenKeys, config, paths, pricing, context).parseStream(
                  onUnparsedCall,
                ),
              ),
            ),
        }
      }
      return createClineParser(source, seenKeys, PROVIDER_NAME, 'cline-auto', pricing, context)
    },
  }
}

export const kiloCode = createKiloCodeProvider()
