import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlClient from 'effect/sql/SqlClient'
import * as SqlSchema from 'effect/sql/SqlSchema'

import {
  type CurrencyRate,
  currencyRateRowSchema,
  modelAliasRowSchema,
  type PriceOverride,
  priceOverrideRowSchema,
} from '@/shared/schemas/ledger.js'
import { type LedgerMcpStartupMode, ledgerMcpStartupModeSchema } from '@/shared/schemas/ledger-mcp.js'
import { type SkillsDismissal, skillsSourceSchema } from '@/shared/schemas/skills.js'
import { DEFAULT_CADENCE } from '@/core/domain/sessions/cadence.js'
import { LedgerConfig } from '@/core/ports/repository.js'

export const SELECT_MODEL_ALIASES = 'SELECT model, alias_of FROM model_alias'

export const SELECT_PRICE_OVERRIDES = `
  SELECT model, input_price_per_million, output_price_per_million FROM price_override
`

// Row schemas of the singleton config rows. Columns are aliased to camelCase in SQL.
const displayCurrencyRow = Schema.Struct({ code: Schema.String })
const refreshCadenceRow = Schema.Struct({ value: Schema.String })
const ledgerMcpConfigRow = Schema.Struct({ startupMode: ledgerMcpStartupModeSchema })
// `source` is read as text and narrowed below: a row whose source is no longer a skills source matches no
// candidate, so it is left out rather than failing the read.
const skillDismissalRow = Schema.Struct({
  source: Schema.String,
  name: Schema.String,
  reason: Schema.String,
  created: Schema.String,
})
const isSkillsSource = Schema.is(skillsSourceSchema)

// These ports expose only SqlError, and every singleton read already falls back to its default when the row is
// absent: a stored value that fails its schema falls back the same way instead of crossing the port.
const orDefault =
  <A>(fallback: A) =>
  <E>(effect: Effect.Effect<Option.Option<A>, E>): Effect.Effect<A, Exclude<E, Schema.SchemaError>> =>
    effect.pipe(
      Effect.catchIf(Schema.isSchemaError, () => Effect.succeedNone),
      Effect.map(Option.getOrElse(() => fallback)),
    ) as Effect.Effect<A, Exclude<E, Schema.SchemaError>>

export const LedgerConfigLive = Layer.effect(
  LedgerConfig,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient

    const findModelAliases = SqlSchema.findAll({
      Request: Schema.Void,
      Result: modelAliasRowSchema,
      execute: () => sql.unsafe(SELECT_MODEL_ALIASES),
    })

    const findPriceOverrides = SqlSchema.findAll({
      Request: Schema.Void,
      Result: priceOverrideRowSchema,
      execute: () => sql.unsafe(SELECT_PRICE_OVERRIDES),
    })

    const findCurrencyRate = SqlSchema.findOneOption({
      Request: Schema.String,
      Result: currencyRateRowSchema,
      execute: code => sql.unsafe('SELECT code, symbol, rate, updated_at FROM currency_rate WHERE code = ?', [code]),
    })

    const findDisplayCurrency = SqlSchema.findOneOption({
      Request: Schema.Void,
      Result: displayCurrencyRow,
      execute: () => sql.unsafe('SELECT code FROM display_currency_config WHERE id = 1'),
    })

    const findRefreshCadence = SqlSchema.findOneOption({
      Request: Schema.Void,
      Result: refreshCadenceRow,
      execute: () => sql.unsafe('SELECT value FROM refresh_cadence_config WHERE id = 1'),
    })

    const findLedgerMcpConfig = SqlSchema.findOneOption({
      Request: Schema.Void,
      Result: ledgerMcpConfigRow,
      execute: () => sql.unsafe('SELECT startup_mode AS "startupMode" FROM ledger_mcp_config WHERE id = 1'),
    })

    const findSkillDismissals = SqlSchema.findAll({
      Request: Schema.Void,
      Result: skillDismissalRow,
      execute: () => sql.unsafe('SELECT source, name, reason, created FROM skills_dismissal_config'),
    })

    const setModelAlias = Effect.fn('LedgerConfig.setModelAlias')(function* (model: string, aliasOf: string) {
      yield* sql.unsafe(
        'INSERT INTO model_alias (model, alias_of) VALUES (?, ?) ON CONFLICT(model) DO UPDATE SET alias_of = excluded.alias_of',
        [model, aliasOf],
      )
    })

    const removeModelAlias = Effect.fn('LedgerConfig.removeModelAlias')(function* (model: string) {
      yield* sql.unsafe('DELETE FROM model_alias WHERE model = ?', [model])
    })

    const getModelAliases = Effect.fn('LedgerConfig.getModelAliases')(function* () {
      return yield* findModelAliases(undefined)
    })

    const setPriceOverride = Effect.fn('LedgerConfig.setPriceOverride')(function* (
      model: string,
      override: Omit<PriceOverride, 'model'>,
    ) {
      yield* sql.unsafe(
        `
        INSERT INTO price_override (model, input_price_per_million, output_price_per_million) VALUES (?, ?, ?)
        ON CONFLICT(model) DO UPDATE SET input_price_per_million = excluded.input_price_per_million, output_price_per_million = excluded.output_price_per_million
      `,
        [model, override.inputPricePerMillion, override.outputPricePerMillion],
      )
    })

    const removePriceOverride = Effect.fn('LedgerConfig.removePriceOverride')(function* (model: string) {
      yield* sql.unsafe('DELETE FROM price_override WHERE model = ?', [model])
    })

    const getPriceOverrides = Effect.fn('LedgerConfig.getPriceOverrides')(function* () {
      return yield* findPriceOverrides(undefined)
    })

    const getCurrencyRate = Effect.fn('LedgerConfig.getCurrencyRate')(function* (code: string) {
      return Option.getOrNull(yield* findCurrencyRate(code))
    })

    const getDisplayCurrency = Effect.fn('LedgerConfig.getDisplayCurrency')(function* () {
      return yield* findDisplayCurrency(undefined).pipe(Effect.map(Option.map(row => row.code)), orDefault('USD'))
    })

    const getRefreshCadence = Effect.fn('LedgerConfig.getRefreshCadence')(function* () {
      return yield* findRefreshCadence(undefined).pipe(
        Effect.map(Option.map(row => row.value)),
        orDefault(DEFAULT_CADENCE),
      )
    })

    const getLedgerMcpStartupMode = Effect.fn('LedgerConfig.getLedgerMcpStartupMode')(function* () {
      return yield* findLedgerMcpConfig(undefined).pipe(
        Effect.map(Option.map(row => row.startupMode)),
        orDefault<LedgerMcpStartupMode>('on-demand'),
      )
    })

    const getSkillDismissals = Effect.fn('LedgerConfig.getSkillDismissals')(function* () {
      // Every column is TEXT NOT NULL, so only a non-text value can fail the row schema: a defect, not a port error.
      const rows = yield* findSkillDismissals(undefined).pipe(Effect.catchIf(Schema.isSchemaError, Effect.die))
      return rows.flatMap((row): SkillsDismissal[] =>
        isSkillsSource(row.source) ? [{ ...row, source: row.source }] : [],
      )
    })

    const setCurrencyRate = Effect.fn('LedgerConfig.setCurrencyRate')(function* (rate: CurrencyRate) {
      yield* sql.unsafe(
        `
        INSERT INTO currency_rate (code, symbol, rate, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(code) DO UPDATE SET symbol = excluded.symbol, rate = excluded.rate, updated_at = excluded.updated_at
      `,
        [rate.code, rate.symbol, rate.rate, rate.updatedAt],
      )
    })

    const setDisplayCurrency = Effect.fn('LedgerConfig.setDisplayCurrency')(function* (code: string) {
      yield* sql.unsafe(
        `
        INSERT INTO display_currency_config (id, code) VALUES (1, ?)
        ON CONFLICT(id) DO UPDATE SET code = excluded.code
      `,
        [code],
      )
    })

    const setRefreshCadence = Effect.fn('LedgerConfig.setRefreshCadence')(function* (value: string) {
      yield* sql.unsafe(
        `
        INSERT INTO refresh_cadence_config (id, value) VALUES (1, ?)
        ON CONFLICT(id) DO UPDATE SET value = excluded.value
      `,
        [value],
      )
    })

    const setLedgerMcpStartupMode = Effect.fn('LedgerConfig.setLedgerMcpStartupMode')(function* (
      mode: LedgerMcpStartupMode,
    ) {
      yield* sql.unsafe(
        `
        INSERT INTO ledger_mcp_config (id, startup_mode) VALUES (1, ?)
        ON CONFLICT(id) DO UPDATE SET startup_mode = excluded.startup_mode
      `,
        [mode],
      )
    })

    const dismissSkill = Effect.fn('LedgerConfig.dismissSkill')(function* (
      source: SkillsDismissal['source'],
      name: string,
      reason: string,
      created: string,
    ) {
      yield* sql.unsafe(
        `
        INSERT INTO skills_dismissal_config (source, name, reason, created)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(source, name) DO UPDATE SET reason = excluded.reason, created = excluded.created
      `,
        [source, name, reason, created],
      )
    })
    return LedgerConfig.of({
      getModelAliases,
      setModelAlias,
      removeModelAlias,
      getPriceOverrides,
      setPriceOverride,
      removePriceOverride,
      getCurrencyRate,
      setCurrencyRate,
      getDisplayCurrency,
      setDisplayCurrency,
      getRefreshCadence,
      setRefreshCadence,
      getLedgerMcpStartupMode,
      setLedgerMcpStartupMode,
      getSkillDismissals,
      dismissSkill,
    })
  }),
)
