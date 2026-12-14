import * as Effect from 'effect/Effect'
import { homedir } from 'os'
import { join } from 'path'

import type { DateRange } from '@/core/domain/observations/types.js'
import { resolveAppPaths } from '@/infrastructure/config/app-config.js'
import { type AppPaths, platformFor } from '@/infrastructure/config/environment.js'
import { getShortModelName } from '@/infrastructure/pricing/models.js'
import { captureScanPricing } from '@/infrastructure/pricing/models.js'
import type {
  Provider,
  ProviderScanContext,
  SessionParser,
  SessionSource,
} from '@/infrastructure/provider-adapters/types.js'
import {
  createClineParser,
  discoverClineTaskCandidatesInBaseDirsEffect,
} from '@/infrastructure/provider-adapters/vscode-cline-parser.js'

const PROVIDER_NAME = 'ibm-bob'
const DISPLAY_NAME = 'IBM Bob'
const EXTENSION_ID = 'ibm.bob-code'
const FALLBACK_MODEL = 'ibm-bob-auto'

export function getIBMBobGlobalStorageDirs(paths: AppPaths): string[] {
  const home = homedir()
  if (process.platform === 'darwin') {
    return [
      join(home, 'Library', 'Application Support', 'IBM Bob', 'User', 'globalStorage', EXTENSION_ID),
      join(home, 'Library', 'Application Support', 'Bob-IDE', 'User', 'globalStorage', EXTENSION_ID),
    ]
  }
  if (process.platform === 'win32') {
    const appData = platformFor(paths).appData ?? join(home, 'AppData', 'Roaming')
    return [
      join(appData, 'IBM Bob', 'User', 'globalStorage', EXTENSION_ID),
      join(appData, 'Bob-IDE', 'User', 'globalStorage', EXTENSION_ID),
    ]
  }
  const configHome = platformFor(paths).xdgConfigHome ?? join(home, '.config')
  return [
    join(configHome, 'IBM Bob', 'User', 'globalStorage', EXTENSION_ID),
    join(configHome, 'Bob-IDE', 'User', 'globalStorage', EXTENSION_ID),
  ]
}

export function createIBMBobProvider(overrideDir?: string, paths?: AppPaths): Provider {
  const discoverEffect = Effect.fnUntraced(function* () {
    const dirs = overrideDir ? [overrideDir] : getIBMBobGlobalStorageDirs(yield* resolveAppPaths(paths))
    const candidates = yield* discoverClineTaskCandidatesInBaseDirsEffect(dirs, PROVIDER_NAME, DISPLAY_NAME)
    return candidates.map(candidate => candidate.source)
  })

  return {
    name: PROVIDER_NAME,
    displayName: DISPLAY_NAME,

    modelDisplayName(model: string): string {
      return getShortModelName(model)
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
    ): SessionParser {
      const pricing = context?.pricing ?? captureScanPricing()
      return createClineParser(source, seenKeys, PROVIDER_NAME, FALLBACK_MODEL, pricing, context)
    },
  }
}

export const ibmBob = createIBMBobProvider()
