import {
  DEFAULT_SKILLS_THRESHOLDS,
  type SkillsPayload,
  skillsPayloadSchema,
  type SkillsThresholds,
} from '@watchtower/shared/schemas/skills'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type { SqlError } from 'effect/sql/SqlError'

import { calculateSkillsView } from '../../analytics/detectors/skills-calculation.js'
import { buildSessionSummariesFromSnapshotResult } from '../../analytics/projections/aggregate-calculation.js'
import { overviewQueryRanges } from '../../domain/sessions/overview-scope.js'
import { AssistantSetup } from '../../ports/assistant-setup.js'
import { PricingDiagnostics } from '../../ports/pricing-diagnostics.js'
import type { LedgerQueries } from '../../ports/repository.js'
import { LedgerConfig } from '../../ports/repository.js'
import { loadLedgerQuerySnapshotEffect } from './ledger-query-snapshot.js'
import type { ScopedViewQueryInputs } from './view-queries.js'

const decodeSkillsPayload = Schema.decodeUnknownEffect(skillsPayloadSchema)

export type SkillsViewQueryInputs = ScopedViewQueryInputs & {
  readonly thresholds?: SkillsThresholds
  readonly homeDir?: string
}

export const querySkillsView = Effect.fn('querySkillsView')(function* (
  input: SkillsViewQueryInputs,
): Effect.fn.Return<
  SkillsPayload,
  SqlError | Schema.SchemaError,
  LedgerQueries | LedgerConfig | AssistantSetup | PricingDiagnostics
> {
  const now = DateTime.toDateUtc(yield* DateTime.now)
  const { range: dateRange, readRange } = overviewQueryRanges(input.scope, now)
  const snapshot = yield* loadLedgerQuerySnapshotEffect(input, readRange)
  const aggregation = buildSessionSummariesFromSnapshotResult(snapshot, {
    range: dateRange,
    provider: input.scope.provider,
  })
  const config = yield* LedgerConfig
  const dismissals = yield* config.getSkillDismissals()
  const setup = yield* AssistantSetup
  const workingDirectories = [
    ...new Set(aggregation.summaries.flatMap(summary => (summary.workingDirectory ? [summary.workingDirectory] : []))),
  ]
  const inventory = yield* setup.getSkillInventory(workingDirectories, input.homeDir)
  const payload = calculateSkillsView(
    aggregation.summaries,
    inventory,
    dateRange,
    input.thresholds ?? DEFAULT_SKILLS_THRESHOLDS,
    dismissals,
  )
  const diagnostics = yield* PricingDiagnostics
  yield* diagnostics.reportUnpricedModels(aggregation.unpricedModels)
  return yield* decodeSkillsPayload(payload)
})
