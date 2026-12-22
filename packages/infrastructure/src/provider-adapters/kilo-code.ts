import type { DateRange } from '@watchtower/core/domain/observations/types'
import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'
import { homedir } from 'os'
import { join } from 'path'

import { type AppConfig, resolveAppPaths } from '../config/app-config.js'
import { type AppPaths, platformFor } from '../config/environment.js'
import { captureScanPricing } from '../pricing/models.js'
import {
  createSqliteSessionParser,
  discoverSqliteSessionsEffect,
  OPENCODE_FAMILY_1X,
  type SqliteProviderConfig,
} from './opencode-family-sqlite.js'
import type { Provider, ProviderScanContext, SessionParser, SessionSource } from './types.js'
import { createClineParser, discoverClineTaskCandidatesEffect } from './vscode-cline-parser.js'

const EXTENSION_ID = 'kilocode.kilo-code'
const PROVIDER_NAME = 'kilo-code'

// 1.x only, on purpose: it keeps a Kilo database out of OpenCode's 2.x reads (ADR 0006).
export function getSqliteConfig(paths: AppPaths): SqliteProviderConfig {
  const base = platformFor(paths).xdgDataHome ?? join(homedir(), '.local', 'share')
  return {
    providerName: PROVIDER_NAME,
    displayName: 'KiloCode',
    dbDir: join(base, 'kilo'),
    dbFilePrefix: 'kilo',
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
