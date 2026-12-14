import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { looksLikeLocalModel } from '@/core/domain/pricing/pricing-calculation.js'
import { PricingDiagnostics } from '@/core/ports/pricing-diagnostics.js'
import { AppConfig } from '@/infrastructure/config/app-config.js'
import { type AppPaths, overrideFor } from '@/infrastructure/config/environment.js'
import { queueLogRecord } from '@/infrastructure/ingestion/file-errors.js'

/** Compatibility re-export; the model-name predicate is pure pricing logic. */
export { looksLikeLocalModel }

const warnedUnknownModels = new Set<string>()

function shouldWarnAboutUnknownModel(name: string, paths: AppPaths | undefined): boolean {
  if (!name || name === '<synthetic>' || warnedUnknownModels.has(name)) return false
  if (looksLikeLocalModel(name)) return false
  return paths !== undefined && overrideFor(paths, 'WATCHTOWER_VERBOSE') === '1'
}

/**
 * The verbose-only `pricing.unpriced` notice, gated on `WATCHTOWER_VERBOSE` in the record the caller read from
 * `AppConfig`. A caller with no record (a direct helper call outside a scan) passes `undefined` and gets no notice.
 */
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

/** Compatibility entry point for synchronous callers until their query migration. */
export function reportUnpricedModels(models: Iterable<string>, paths: AppPaths): void {
  for (const model of new Set(models)) warnAboutUnknownModel(model, paths)
}

/** Reads the isolate's `AppConfig.paths` once, so the verbose gate is the one the root configured. */
export const PricingDiagnosticsLive = Layer.effect(
  PricingDiagnostics,
  AppConfig.useSync(config =>
    PricingDiagnostics.of({
      reportUnpricedModels: models => Effect.sync(() => reportUnpricedModels(models, config.paths)),
    }),
  ),
)
