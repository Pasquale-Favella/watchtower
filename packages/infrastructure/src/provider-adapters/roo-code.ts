import type { DateRange } from '@watchtower/core/domain/observations/types'
import * as Effect from 'effect/Effect'

import { captureScanPricing } from '../pricing/models.js'
import type { Provider, ProviderScanContext, SessionParser, SessionSource } from './types.js'
import { createClineParser, discoverClineTaskCandidatesEffect } from './vscode-cline-parser.js'

const EXTENSION_ID = 'rooveterinaryinc.roo-cline'

export function createRooCodeProvider(overrideDir?: string | string[]): Provider {
  const discoverEffect = () =>
    discoverClineTaskCandidatesEffect(EXTENSION_ID, 'roo-code', 'Roo Code', overrideDir).pipe(
      Effect.map(candidates => candidates.map(candidate => candidate.source)),
    )

  return {
    name: 'roo-code',
    displayName: 'Roo Code',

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
    ): SessionParser {
      const pricing = context?.pricing ?? captureScanPricing()
      return createClineParser(source, seenKeys, 'roo-code', 'cline-auto', pricing, context)
    },
  }
}

export const rooCode = createRooCodeProvider()
