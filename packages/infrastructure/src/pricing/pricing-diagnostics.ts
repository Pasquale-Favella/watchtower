import { looksLikeLocalModel } from '@watchtower/core/domain/pricing/pricing-calculation'
import { PricingDiagnostics } from '@watchtower/core/ports/pricing-diagnostics'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { AppConfig } from '../config/app-config.js'
import { type AppPaths, overrideFor } from '../config/environment.js'
import { queueLogRecord } from '../ingestion/file-errors.js'

export { looksLikeLocalModel }

const warnedUnknownModels = new Set<string>()

function shouldWarnAboutUnknownModel(name: string, paths: AppPaths | undefined): boolean {
  if (!name || name === '<synthetic>' || warnedUnknownModels.has(name)) return false
  if (looksLikeLocalModel(name)) return false
  return paths !== undefined && overrideFor(paths, 'WATCHTOWER_VERBOSE') === '1'
}

/** Silent when there is no record to read the verbose gate from (a direct call outside a scan). */
export function warnAboutUnknownModel(name: string, paths: AppPaths | undefined): void {
  if (!shouldWarnAboutUnknownModel(name, paths)) return
  warnedUnknownModels.add(name)
  const safeName = name.replace(/[\x00-\x1F\x7F-\x9F]/g, '?').slice(0, 200)
  queueLogRecord({
    logEvent: 'pricing.unpriced',
    level: 'warn',
    fields: { op: 'pricing', model: safeName, code: 'unpriced' },
  })
}

export function reportUnpricedModels(models: Iterable<string>, paths: AppPaths): void {
  for (const model of new Set(models)) warnAboutUnknownModel(model, paths)
}

export const PricingDiagnosticsLive = Layer.effect(
  PricingDiagnostics,
  AppConfig.useSync(config =>
    PricingDiagnostics.of({
      reportUnpricedModels: models => Effect.sync(() => reportUnpricedModels(models, config.paths)),
    }),
  ),
)
