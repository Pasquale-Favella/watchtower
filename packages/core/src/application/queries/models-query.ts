import { type ModelsConfig, type ModelsPayload, modelsPayloadSchema } from '@watchtower/shared/schemas/models'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type { SqlError } from 'effect/sql/SqlError'

import { buildSessionSummariesFromSnapshotResult } from '../../analytics/projections/aggregate-calculation.js'
import { calculateModelsPayload } from '../../analytics/projections/models-calculation.js'
import { overviewQueryRanges } from '../../domain/sessions/overview-scope.js'
import { PricingDiagnostics } from '../../ports/pricing-diagnostics.js'
import type { LedgerQueries } from '../../ports/repository.js'
import { loadLedgerQuerySnapshotEffect } from './ledger-query-snapshot.js'
import type { ScopedViewQueryInputs } from './view-queries.js'

const decodeModelsPayload = Schema.decodeUnknownEffect(modelsPayloadSchema)

export const queryModelsView = Effect.fn('queryModelsView')(function* (
  input: ScopedViewQueryInputs,
): Effect.fn.Return<ModelsPayload, SqlError | Schema.SchemaError, LedgerQueries | PricingDiagnostics> {
  const now = DateTime.toDateUtc(yield* DateTime.now)
  const { range, readRange } = overviewQueryRanges(input.scope, now)
  const snapshot = yield* loadLedgerQuerySnapshotEffect(input, readRange)
  const calculation = buildSessionSummariesFromSnapshotResult(snapshot, {
    range,
    provider: input.scope.provider,
  })
  const config: ModelsConfig = {
    aliases: [...snapshot.aliases],
    overrides: [...snapshot.overrides],
  }
  const payload = calculateModelsPayload(calculation.summaries, config, snapshot.catalogue)
  const diagnostics = yield* PricingDiagnostics
  yield* diagnostics.reportUnpricedModels(calculation.unpricedModels)
  return yield* decodeModelsPayload(payload)
})
