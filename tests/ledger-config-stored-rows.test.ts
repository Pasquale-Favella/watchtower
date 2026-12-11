import * as Sqlite from '@effect/sql-sqlite-node'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as SqlClient from 'effect/sql/SqlClient'

import { LedgerConfig } from '../src/core/ports/repository.js'
import { LedgerConfigLive } from '../src/infrastructure/sqlite/ledger-config-live.js'
import { describe, expect, it } from './support/effect.js'

// The config tables of the ledger migrations, with untyped columns so a test can store a value of any type.
const configTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe('CREATE TABLE display_currency_config (id INTEGER PRIMARY KEY, code)')
  yield* sql.unsafe('CREATE TABLE refresh_cadence_config (id INTEGER PRIMARY KEY, value)')
  yield* sql.unsafe('CREATE TABLE ledger_mcp_config (id INTEGER PRIMARY KEY, startup_mode)')
  yield* sql.unsafe('CREATE TABLE skills_dismissal_config (source, name, reason, created, PRIMARY KEY (source, name))')
})

const withConfig = <A, E>(effect: Effect.Effect<A, E, LedgerConfig | SqlClient.SqlClient>) =>
  Effect.gen(function* () {
    yield* configTables
    return yield* effect
  }).pipe(
    Effect.provide(LedgerConfigLive.pipe(Layer.provideMerge(Sqlite.SqliteClient.layer({ filename: ':memory:' })))),
  )

describe('ledger config singleton rows', () => {
  it.effect('reads the defaults when no row is stored', () =>
    withConfig(
      Effect.gen(function* () {
        const config = yield* LedgerConfig
        expect(yield* config.getDisplayCurrency()).toBe('USD')
        expect(yield* config.getLedgerMcpStartupMode()).toBe('on-demand')
        expect(yield* config.getSkillDismissals()).toEqual([])
      }),
    ),
  )

  it.effect('fails the display currency and refresh cadence reads on a stored value of the wrong type', () =>
    withConfig(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const config = yield* LedgerConfig
        yield* sql.unsafe("INSERT INTO display_currency_config (id, code) VALUES (1, X'00')")
        yield* sql.unsafe("INSERT INTO refresh_cadence_config (id, value) VALUES (1, X'00')")
        expect(Schema.isSchemaError(yield* Effect.flip(config.getDisplayCurrency()))).toBe(true)
        expect(Schema.isSchemaError(yield* Effect.flip(config.getRefreshCadence()))).toBe(true)
      }),
    ),
  )

  it.effect('keeps the on-demand fallback for an unknown MCP startup mode', () =>
    withConfig(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const config = yield* LedgerConfig
        yield* sql.unsafe("INSERT INTO ledger_mcp_config (id, startup_mode) VALUES (1, 'later')")
        expect(yield* config.getLedgerMcpStartupMode()).toBe('on-demand')
      }),
    ),
  )

  it.effect('fails the skill dismissals read on a row whose source is not a skills source', () =>
    withConfig(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const config = yield* LedgerConfig
        yield* config.dismissSkill('bash', 'git commit', 'one-off', '2026-07-01T00:00:00.000Z')
        expect(yield* config.getSkillDismissals()).toEqual([
          { source: 'bash', name: 'git commit', reason: 'one-off', created: '2026-07-01T00:00:00.000Z' },
        ])
        yield* sql.unsafe("INSERT INTO skills_dismissal_config VALUES ('plugin', 'x', 'one-off', '2026-07-01')")
        expect(Schema.isSchemaError(yield* Effect.flip(config.getSkillDismissals()))).toBe(true)
      }),
    ),
  )
})
