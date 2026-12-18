import * as Sqlite from '@effect/sql-sqlite-node'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as SqlClient from 'effect/sql/SqlClient'

import { initializeLedger } from '../src/sqlite/ledger-initialization.js'
import { ledgerMigrationJournalSnapshot, ledgerSchemaSnapshot } from './fixtures/ledger-schema-snapshot.js'

const normalizeSql = (sql: unknown) => (typeof sql === 'string' ? sql.replace(/\s+/g, ' ').trim() : sql)

const readSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql.unsafe<{ type: string; name: string; tbl_name: string; sql: string | null }>(
    'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name',
  )
  return rows.map(row => ({ ...row, sql: normalizeSql(row.sql) }))
})

const readJournal = Effect.flatMap(SqlClient.SqlClient, sql =>
  sql.unsafe('SELECT migration_id, name FROM watchtower_sql_migrations ORDER BY migration_id'),
)

const inMemoryLedger = Sqlite.SqliteClient.layer({ filename: ':memory:' })

describe('ledger schema snapshot', () => {
  it.effect('migrates a fresh database to the recorded schema', () =>
    Effect.gen(function* () {
      yield* initializeLedger

      expect(yield* readSchema).toEqual(ledgerSchemaSnapshot)
      expect(yield* readJournal).toEqual(ledgerMigrationJournalSnapshot)
    }).pipe(Effect.provide(inMemoryLedger)),
  )

  it.effect('leaves the recorded schema untouched when the migrations run again', () =>
    Effect.gen(function* () {
      yield* initializeLedger
      yield* initializeLedger

      expect(yield* readSchema).toEqual(ledgerSchemaSnapshot)
      expect(yield* readJournal).toEqual(ledgerMigrationJournalSnapshot)
    }).pipe(Effect.provide(inMemoryLedger)),
  )
})
