import type {
  CurrencyRate,
  LedgerCallRow,
  LedgerSessionRow,
  LedgerSourceRow,
  LedgerTurnRow,
  ModelAlias,
  PortResult,
  PriceOverride,
} from '@watchtower/shared/schemas/ledger'
import type { LedgerMcpStartupMode } from '@watchtower/shared/schemas/ledger-mcp'
import type { PortInput } from '@watchtower/shared/schemas/port'
import type { SkillsDismissal } from '@watchtower/shared/schemas/skills'
import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'
import type * as Schema from 'effect/Schema'
import type { SqlError } from 'effect/sql/SqlError'

import type {
  LedgerCallDiagnosticsRow,
  LedgerCallFactsRow,
  LedgerLifetimeModelRow,
} from '../analytics/projections/read-projections.js'
import type { DateRange } from '../domain/observations/types.js'
import type { ScanPricing } from '../domain/pricing/scan-pricing.js'

/** Scan-derived fact writes and source removal. */
export interface LedgerIngestPort {
  portIn(input: PortInput, pricing?: ScanPricing): Effect.Effect<PortResult, SqlError | Schema.SchemaError>
  deleteSource(
    provider: string,
    envFingerprint: string,
    filePath: string,
  ): Effect.Effect<void, SqlError | Schema.SchemaError>
  clear(): Effect.Effect<void, SqlError>
}

/** Decoded ledger facts and one consistent request snapshot. */
export type LedgerRequestSnapshotData = {
  sources: LedgerSourceRow[]
  sessions: LedgerSessionRow[]
  turns: LedgerTurnRow[]
  calls: LedgerCallFactsRow[]
  callDiagnostics?: LedgerCallDiagnosticsRow[]
  aliases: ModelAlias[]
  overrides: PriceOverride[]
  /** Distinct lifetime identities used to keep pricing diagnostics independent of row pruning. */
  lifetimeModels?: LedgerLifetimeModelRow[]
}

export interface LedgerQueriesPort {
  hasSources(): Effect.Effect<boolean, SqlError>
  getSources(): Effect.Effect<LedgerSourceRow[], SqlError | Schema.SchemaError>
  getSessions(): Effect.Effect<LedgerSessionRow[], SqlError | Schema.SchemaError>
  getTurns(): Effect.Effect<LedgerTurnRow[], SqlError | Schema.SchemaError>
  getCalls(): Effect.Effect<LedgerCallRow[], SqlError | Schema.SchemaError>
  getCallFacts(): Effect.Effect<LedgerCallFactsRow[], SqlError | Schema.SchemaError>
  getRequestSnapshotData(
    range?: DateRange,
    includeCallDiagnostics?: boolean,
  ): Effect.Effect<LedgerRequestSnapshotData, SqlError | Schema.SchemaError>
}

/** User settings that survive ledger clearing. */
export interface LedgerConfigPort {
  getModelAliases(): Effect.Effect<ModelAlias[], SqlError | Schema.SchemaError>
  setModelAlias(model: string, aliasOf: string): Effect.Effect<void, SqlError>
  removeModelAlias(model: string): Effect.Effect<void, SqlError>
  getPriceOverrides(): Effect.Effect<PriceOverride[], SqlError | Schema.SchemaError>
  setPriceOverride(model: string, override: Omit<PriceOverride, 'model'>): Effect.Effect<void, SqlError>
  removePriceOverride(model: string): Effect.Effect<void, SqlError>
  getCurrencyRate(code: string): Effect.Effect<CurrencyRate | null, SqlError | Schema.SchemaError>
  setCurrencyRate(rate: CurrencyRate): Effect.Effect<void, SqlError>
  getDisplayCurrency(): Effect.Effect<string, SqlError | Schema.SchemaError>
  setDisplayCurrency(code: string): Effect.Effect<void, SqlError>
  getRefreshCadence(): Effect.Effect<string, SqlError | Schema.SchemaError>
  setRefreshCadence(value: string): Effect.Effect<void, SqlError>
  /** A stored mode this version does not know reads as the default `on-demand`. */
  getLedgerMcpStartupMode(): Effect.Effect<LedgerMcpStartupMode, SqlError>
  setLedgerMcpStartupMode(mode: LedgerMcpStartupMode): Effect.Effect<void, SqlError>
  getSkillDismissals(): Effect.Effect<SkillsDismissal[], SqlError | Schema.SchemaError>
  dismissSkill(
    source: SkillsDismissal['source'],
    name: string,
    reason: string,
    created: string,
  ): Effect.Effect<void, SqlError>
}

export class LedgerIngest extends Context.Service<LedgerIngest, LedgerIngestPort>()('watchtower/store/LedgerIngest') {}

export class LedgerQueries extends Context.Service<LedgerQueries, LedgerQueriesPort>()(
  'watchtower/store/LedgerQueries',
) {}

export class LedgerConfig extends Context.Service<LedgerConfig, LedgerConfigPort>()('watchtower/store/LedgerConfig') {}
