import { readdirSync } from 'node:fs'
import { join } from 'node:path'

import * as Sqlite from '@effect/sql-sqlite-node'
import * as Effect from 'effect/Effect'
import * as SqlClient from 'effect/sql/SqlClient'

import { ledgerMigrations } from '@/infrastructure/sqlite/ledger/migrations/registry.js'
import { initializeLedger } from '@/infrastructure/sqlite/ledger-initialization.js'
import type { SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

import { ledgerMigrationJournalSnapshot, ledgerSchemaSnapshot } from './fixtures/ledger-schema-snapshot.js'
import { describe, expect, it } from './support/effect.js'

const migrationsDirectory = join(import.meta.dirname, '../src/infrastructure/sqlite/ledger/migrations')
const migrationFile = /^\d{3}_[a-z0-9_]+\.ts$/

const migrationFileName = (migration: SqliteMigration) =>
  `${String(migration.version).padStart(3, '0')}_${migration.name}.ts`

const inMemoryLedger = Sqlite.SqliteClient.layer({ filename: ':memory:' })

const readJournal = Effect.flatMap(SqlClient.SqlClient, sql =>
  sql.unsafe<{ migration_id: number; name: string; created_at: string }>(
    'SELECT migration_id, name, created_at FROM watchtower_sql_migrations ORDER BY migration_id',
  ),
)

const readSchemaObjects = Effect.flatMap(SqlClient.SqlClient, sql =>
  sql.unsafe<{ type: string; name: string }>('SELECT type, name FROM sqlite_master ORDER BY type, name'),
)

describe('ledger migrations', () => {
  it.effect('registers every migration file exactly once, contiguous from version 1', () =>
    Effect.gen(function* () {
      const entries = readdirSync(migrationsDirectory)
      const files = entries.filter(entry => migrationFile.test(entry)).sort()

      expect(entries.filter(entry => entry !== 'registry.ts' && !migrationFile.test(entry))).toEqual([])
      expect(ledgerMigrations.map(migrationFileName)).toEqual(files)
      expect(ledgerMigrations.map(migration => migration.version)).toEqual(files.map((_, index) => index + 1))
      expect(new Set(ledgerMigrations).size).toBe(ledgerMigrations.length)
      for (const [index, file] of files.entries()) {
        const module = (yield* Effect.promise(() => import(join(migrationsDirectory, file)))) as {
          readonly migration: SqliteMigration
        }
        expect(ledgerMigrations[index]).toBe(module.migration)
      }
    }),
  )

  it.effect('keeps the versions and names a ledger already recorded', () =>
    Effect.sync(() => {
      expect(ledgerMigrations.map(({ version, name }) => ({ migration_id: version, name }))).toEqual(
        ledgerMigrationJournalSnapshot,
      )
    }),
  )

  it.effect('treats a ledger migrated before the per-file registry as up to date', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      // Rebuild the recorded schema and journal without running any registry migration, as an earlier build left it.
      const statements = ledgerSchemaSnapshot
        .flatMap(({ type, name, sql }) => (sql === null || name === 'sqlite_sequence' ? [] : [{ type, sql }]))
        .sort((left, right) => (left.type === right.type ? 0 : left.type === 'table' ? -1 : 1))
      for (const entry of statements) yield* sql.unsafe(entry.sql)
      yield* sql.unsafe(
        "INSERT INTO watchtower_sql_migrations (migration_id, name, created_at) VALUES (1, 'initial_ledger_schema', '2026-01-01 00:00:00'), (2, 'index_session_detail_reads', '2026-01-02 00:00:00')",
      )
      const schemaBefore = yield* readSchemaObjects

      yield* initializeLedger

      expect(yield* readJournal).toEqual([
        { migration_id: 1, name: 'initial_ledger_schema', created_at: '2026-01-01 00:00:00' },
        { migration_id: 2, name: 'index_session_detail_reads', created_at: '2026-01-02 00:00:00' },
      ])
      expect(yield* readSchemaObjects).toEqual(schemaBefore)
    }).pipe(Effect.provide(inMemoryLedger)),
  )
})
