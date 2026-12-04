import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as Effect from 'effect/Effect'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as SqlClient from 'effect/sql/SqlClient'
import { describe, expect, it } from 'vitest'

import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import { runSqliteMigrations, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'
import { workspaceMigrations } from '@/infrastructure/sqlite/workspace/migrations/registry.js'
import { WorkspaceStoreLive } from '@/infrastructure/sqlite/workspace/workspace-store.js'

import { type NativeSqliteRuntime, withNativeSqliteRuntime } from './fixtures/native-sqlite-runtime.js'
import { workspaceMigrationJournalSnapshot, workspaceSchemaSnapshot } from './fixtures/workspace-schema-snapshot.js'

const migrationsDirectory = join(import.meta.dirname, '../src/infrastructure/sqlite/workspace/migrations')
const migrationFile = /^\d{3}_[a-z0-9_]+\.ts$/

const migrationFileName = (migration: SqliteMigration) =>
  `${String(migration.version).padStart(3, '0')}_${migration.name}.ts`

const readSchema = (runtime: NativeSqliteRuntime) => {
  const sql = runtime.runSync(SqlClient.SqlClient)
  return runtime.runSync(sql.unsafe('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name'))
}

const readJournal = (runtime: NativeSqliteRuntime) => {
  const sql = runtime.runSync(SqlClient.SqlClient)
  return runtime.runSync(sql.unsafe('SELECT migration_id, name FROM watchtower_sql_migrations ORDER BY migration_id'))
}

describe('workspace migrations', () => {
  it('registers every migration file exactly once, in version order', async () => {
    const entries = readdirSync(migrationsDirectory)
    const files = entries.filter(entry => migrationFile.test(entry)).sort()

    expect(entries.filter(entry => entry !== 'registry.ts' && !migrationFile.test(entry))).toEqual([])
    expect(workspaceMigrations.map(migrationFileName)).toEqual(files)
    expect(new Set(workspaceMigrations).size).toBe(workspaceMigrations.length)
    for (const [index, file] of files.entries()) {
      const module = (await import(join(migrationsDirectory, file))) as { readonly migration: SqliteMigration }
      expect(workspaceMigrations[index]).toBe(module.migration)
    }
  })

  it('migrates a fresh database to the recorded schema', async () => {
    await withNativeSqliteRuntime(':memory:', runtime => {
      runtime.runSync(runSqliteMigrations(workspaceMigrations))

      expect(readSchema(runtime)).toEqual(workspaceSchemaSnapshot)
      expect(readJournal(runtime)).toEqual(workspaceMigrationJournalSnapshot)
    })
  })

  it('opens a fresh store on the recorded schema', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'watchtower-workspace-migrations-'))
    const filename = join(directory, 'workspace.db')
    try {
      const store = ManagedRuntime.make(WorkspaceStoreLive({ filename }))
      await store.runPromise(WorkspaceStore)
      await store.dispose()

      await withNativeSqliteRuntime(filename, runtime => {
        expect(readSchema(runtime)).toEqual(workspaceSchemaSnapshot)
        expect(readJournal(runtime)).toEqual(workspaceMigrationJournalSnapshot)
      })
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('upgrades a database from an intermediate version and keeps its rows', async () => {
    await withNativeSqliteRuntime(':memory:', runtime => {
      const sql = runtime.runSync(SqlClient.SqlClient)
      runtime.runSync(runSqliteMigrations(workspaceMigrations.slice(0, 14)))
      runtime.runSync(
        Effect.all([
          sql.unsafe("INSERT INTO workspace_project (id, payload) VALUES ('project-1', '{}')"),
          sql.unsafe(
            "INSERT INTO workspace_checkout (id, project_id, payload) VALUES ('checkout-1', 'project-1', '{}')",
          ),
          sql.unsafe(
            "INSERT INTO workspace_task (id, project_id, payload) VALUES ('side-task:1', 'project-1', '{}'), ('task-1', 'project-1', '{}')",
          ),
          sql.unsafe(
            "INSERT INTO workspace_conversation (id, task_id, payload) VALUES ('conversation-1', 'task-1', '{}')",
          ),
          sql.unsafe(
            "INSERT INTO workspace_agent_run (id, task_id, checkout_id, generation, status, submitted_at, payload) VALUES ('run-1', 'task-1', 'checkout-1', 1, 'completed', '2026-01-01T00:00:00.000Z', '{}')",
          ),
          sql.unsafe(
            "INSERT INTO workspace_message (id, run_id, conversation_id, role, content, created_at) VALUES ('message-1', 'run-1', 'conversation-1', 'user', 'hello', '2026-01-01T00:00:00.000Z')",
          ),
        ]),
      )

      runtime.runSync(runSqliteMigrations(workspaceMigrations))

      expect(readSchema(runtime)).toEqual(workspaceSchemaSnapshot)
      expect(readJournal(runtime)).toEqual(workspaceMigrationJournalSnapshot)
      expect(runtime.runSync(sql.unsafe('SELECT id, side_chat FROM workspace_task ORDER BY id'))).toEqual([
        { id: 'side-task:1', side_chat: 1 },
        { id: 'task-1', side_chat: 0 },
      ])
      expect(
        runtime.runSync(
          sql.unsafe('SELECT id, content, attachments, origin, delegation_id, chat_sender FROM workspace_message'),
        ),
      ).toEqual([
        {
          id: 'message-1',
          content: 'hello',
          attachments: '[]',
          origin: 'user',
          delegation_id: null,
          chat_sender: null,
        },
      ])
    })
  })

  it('leaves a migrated database untouched when the migrations run again', async () => {
    await withNativeSqliteRuntime(':memory:', runtime => {
      const sql = runtime.runSync(SqlClient.SqlClient)
      runtime.runSync(runSqliteMigrations(workspaceMigrations))
      runtime.runSync(sql.unsafe("INSERT INTO workspace_project (id, payload) VALUES ('project-1', '{}')"))
      const journal = runtime.runSync(sql.unsafe('SELECT * FROM watchtower_sql_migrations ORDER BY migration_id'))

      runtime.runSync(runSqliteMigrations(workspaceMigrations))

      expect(readSchema(runtime)).toEqual(workspaceSchemaSnapshot)
      expect(runtime.runSync(sql.unsafe('SELECT * FROM watchtower_sql_migrations ORDER BY migration_id'))).toEqual(
        journal,
      )
      expect(runtime.runSync(sql.unsafe('SELECT id FROM workspace_project'))).toEqual([{ id: 'project-1' }])
    })
  })
})
