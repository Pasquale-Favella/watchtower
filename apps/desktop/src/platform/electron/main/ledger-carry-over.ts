import { openDatabase, type SqliteDatabase } from '@watchtower/infrastructure/ingestion/sqlite'
import {
  type ModelAlias,
  modelAliasRowSchema,
  type PriceOverride,
  priceOverrideRowSchema,
} from '@watchtower/shared/schemas/ledger'
import { type LedgerMcpStartupMode, ledgerMcpStartupModeSchema } from '@watchtower/shared/schemas/ledger-mcp'
import { type SkillsDismissalRequest, skillsSourceSchema } from '@watchtower/shared/schemas/skills'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

/**
 * The ledger-only data still readable in a damaged ledger file. `undefined` means the file could not be read for that
 * data; an empty list or `null` means nothing was stored.
 */
export interface LedgerCarryOver {
  readonly modelAliases: ReadonlyArray<ModelAlias> | undefined
  readonly priceOverrides: ReadonlyArray<PriceOverride> | undefined
  readonly displayCurrency: string | null | undefined
  readonly refreshCadence: string | null | undefined
  readonly skillDismissals: ReadonlyArray<SkillsDismissalRequest> | undefined
  readonly ledgerMcpStartup: LedgerMcpStartupMode | null | undefined
}

export const UNREADABLE_CARRY_OVER: LedgerCarryOver = {
  modelAliases: undefined,
  priceOverrides: undefined,
  displayCurrency: undefined,
  refreshCadence: undefined,
  skillDismissals: undefined,
  ledgerMcpStartup: undefined,
}

const codeRow = Schema.Struct({ code: Schema.String })
const valueRow = Schema.Struct({ value: Schema.String })
const startupRow = Schema.Struct({ startup_mode: ledgerMcpStartupModeSchema })
const dismissalRow = Schema.Struct({ source: skillsSourceSchema, name: Schema.String, reason: Schema.String })

/** The rows of one query that decode; `undefined` when the query itself fails (a damaged page, a missing table). */
function readRows<S extends Schema.ConstraintDecoder<unknown>>(
  db: SqliteDatabase,
  sql: string,
  schema: S,
): ReadonlyArray<S['Type']> | undefined {
  let rows: ReadonlyArray<unknown>
  try {
    rows = db.query(sql)
  } catch {
    return undefined
  }
  const decode = Schema.decodeUnknownOption(schema)
  return rows.flatMap(row => Option.toArray(decode({ ...(row as object) })))
}

function readSingleton<S extends Schema.ConstraintDecoder<unknown>, B>(
  db: SqliteDatabase,
  sql: string,
  schema: S,
  pick: (row: S['Type']) => B,
): B | null | undefined {
  const rows = readRows(db, sql, schema)
  if (rows === undefined) return undefined
  const first = rows[0]
  return first === undefined ? null : pick(first)
}

function readAll(db: SqliteDatabase): LedgerCarryOver {
  return {
    modelAliases: readRows(db, 'SELECT model, alias_of FROM model_alias', modelAliasRowSchema),
    priceOverrides: readRows(
      db,
      'SELECT model, input_price_per_million, output_price_per_million FROM price_override',
      priceOverrideRowSchema,
    ),
    displayCurrency: readSingleton(
      db,
      'SELECT code FROM display_currency_config WHERE id = 1',
      codeRow,
      row => row.code,
    ),
    refreshCadence: readSingleton(
      db,
      'SELECT value FROM refresh_cadence_config WHERE id = 1',
      valueRow,
      row => row.value,
    ),
    skillDismissals: readRows(db, 'SELECT source, name, reason FROM skills_dismissal_config', dismissalRow),
    ledgerMcpStartup: readSingleton(
      db,
      'SELECT startup_mode FROM ledger_mcp_config WHERE id = 1',
      startupRow,
      row => row.startup_mode,
    ),
  }
}

/**
 * Reads the ledger-only data (settings that session files cannot rebuild) from a damaged ledger file, opened
 * read-only. Each table is read on its own, so a damaged page loses only what it holds. Never fails: what cannot be
 * read is reported as unreadable.
 */
export const readLedgerCarryOver = (filename: string): Effect.Effect<LedgerCarryOver> =>
  Effect.acquireUseRelease(
    Effect.try({ try: () => openDatabase(filename), catch: () => undefined }),
    db => Effect.sync(() => readAll(db)),
    db =>
      Effect.sync(() => {
        try {
          db.close()
        } catch {
          // A read-only handle on a damaged file: nothing to flush.
        }
      }),
  ).pipe(Effect.orElseSucceed(() => UNREADABLE_CARRY_OVER))
