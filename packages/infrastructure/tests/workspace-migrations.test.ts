import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import * as Effect from 'effect/Effect'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as SqlClient from 'effect/sql/SqlClient'
import { describe, expect, it } from 'vitest'

import { runSqliteMigrations, type SqliteMigration } from '../src/sqlite/sqlite-migrations.js'
import { workspaceMigrations } from '../src/sqlite/workspace/migrations/registry.js'
import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'
import { type NativeSqliteRuntime, withNativeSqliteRuntime } from './fixtures/native-sqlite-runtime.js'
import { workspaceMigrationJournalSnapshot, workspaceSchemaSnapshot } from './fixtures/workspace-schema-snapshot.js'

const migrationsDirectory = join(import.meta.dirname, '../src/sqlite/workspace/migrations')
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

  it('keeps the sender, wake link and attachments of every message when Director is added', async () => {
    await withNativeSqliteRuntime(':memory:', runtime => {
      const sql = runtime.runSync(SqlClient.SqlClient)
      runtime.runSync(runSqliteMigrations(workspaceMigrations.slice(0, 22)))
      runtime.runSync(
        Effect.all([
          sql.unsafe("INSERT INTO workspace_project (id, payload) VALUES ('project-1', '{}')"),
          sql.unsafe(
            "INSERT INTO workspace_checkout (id, project_id, payload) VALUES ('checkout-1', 'project-1', '{}')",
          ),
          sql.unsafe("INSERT INTO workspace_task (id, project_id, payload) VALUES ('task-1', 'project-1', '{}')"),
          sql.unsafe(
            "INSERT INTO workspace_conversation (id, task_id, payload) VALUES ('conversation-1', 'task-1', '{}')",
          ),
          sql.unsafe(
            "INSERT INTO workspace_agent_run (id, task_id, checkout_id, generation, status, submitted_at, payload) VALUES ('run-1', 'task-1', 'checkout-1', 1, 'completed', '2026-01-01T00:00:00.000Z', '{}')",
          ),
          sql.unsafe(`INSERT INTO workspace_message
            (id, run_id, conversation_id, role, content, created_at, attachments, origin, delegation_id, chat_sender)
            VALUES
            ('m-2', 'run-1', 'conversation-1', 'user', 'from a chat', '2026-01-01T00:00:00.000Z', '[1]', 'chat', NULL, '{"title":"A"}'),
            ('m-1', 'run-1', 'conversation-1', 'user', 'from a task', '2026-01-01T00:00:01.000Z', '[2]', 'delegation', 'dlg-1', NULL)`),
        ]),
      )
      const messages = sql.unsafe(
        'SELECT id, run_id, conversation_id, role, content, created_at, attachments, origin, delegation_id, chat_sender FROM workspace_message ORDER BY rowid',
      )
      const before = runtime.runSync(messages)
      expect(before).toHaveLength(2)

      runtime.runSync(runSqliteMigrations(workspaceMigrations))

      expect(runtime.runSync(messages)).toEqual(before)
    })
  })

  it('gives Director settings saved before the schedules an interval, and keeps a chosen one', async () => {
    await withNativeSqliteRuntime(':memory:', runtime => {
      const sql = runtime.runSync(SqlClient.SqlClient)
      const interval = sql.unsafe(
        "SELECT json_extract(payload, '$.checkEveryMinutes') AS minutes FROM workspace_director_settings",
      )
      runtime.runSync(runSqliteMigrations(workspaceMigrations.slice(0, 23)))
      runtime.runSync(sql.unsafe("INSERT INTO workspace_director_settings (singleton, payload) VALUES (1, '{}')"))
      runtime.runSync(runSqliteMigrations(workspaceMigrations))
      expect(runtime.runSync(interval)).toEqual([{ minutes: 30 }])
      runtime.runSync(sql.unsafe(`UPDATE workspace_director_settings SET payload = '{"checkEveryMinutes":5}'`))
      runtime.runSync(workspaceMigrations[23]!.up)
      expect(runtime.runSync(interval)).toEqual([{ minutes: 5 }])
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

  it('copies wakes still owed before the outbox into it, oldest first', async () => {
    await withNativeSqliteRuntime(':memory:', runtime => {
      const sql = runtime.runSync(SqlClient.SqlClient)
      runtime.runSync(runSqliteMigrations(workspaceMigrations.slice(0, 19)))
      const at = '2026-01-01T00:00:00.000Z'
      runtime.runSync(
        Effect.all([
          sql.unsafe("INSERT INTO workspace_project (id, payload) VALUES ('project-1', '{}')"),
          sql.unsafe(
            "INSERT INTO workspace_checkout (id, project_id, payload) VALUES ('checkout-1', 'project-1', '{}')",
          ),
          sql.unsafe(
            "INSERT INTO workspace_task (id, project_id, payload) VALUES ('task-parent', 'project-1', '{}'), ('task-a', 'project-1', '{}'), ('task-b', 'project-1', '{}'), ('task-c', 'project-1', '{}')",
          ),
          sql.unsafe(
            "INSERT INTO workspace_conversation (id, task_id, payload) VALUES ('conversation-1', 'task-parent', '{}')",
          ),
          sql.unsafe(
            `INSERT INTO workspace_agent_run (id, task_id, checkout_id, generation, status, submitted_at, payload) VALUES ('run-1', 'task-parent', 'checkout-1', 1, 'completed', '${at}', '{}')`,
          ),
        ]),
      )
      const delegation = (id: string, task: string, createdAt: string, wakeState: string, settledAt: string | null) =>
        sql.unsafe(
          `INSERT INTO workspace_delegation (id, command_id, parent_task_id, parent_conversation_id, parent_run_id, child_task_id, child_conversation_id, depth, status, wake_state, payload, created_at, settled_at)
           VALUES (?, ?, 'task-parent', 'conversation-1', 'run-1', ?, 'conversation-1', 1, 'completed', ?, '{}', ?, ?)`,
          [id, `command-${id}`, task, wakeState, createdAt, settledAt],
        )
      runtime.runSync(
        Effect.all([
          delegation('dlg-b', 'task-b', '2026-01-02T00:00:00.000Z', 'pending', '2026-01-03T00:00:00.000Z'),
          delegation('dlg-a', 'task-a', '2026-01-01T00:00:00.000Z', 'pending', '2026-01-04T00:00:00.000Z'),
          delegation('dlg-c', 'task-c', '2026-01-01T00:00:00.000Z', 'delivered', '2026-01-02T00:00:00.000Z'),
        ]),
      )

      runtime.runSync(runSqliteMigrations(workspaceMigrations))

      expect(
        runtime.runSync(
          sql.unsafe(
            'SELECT id, kind, payload, status, attempts, available_at, dedupe_key FROM workspace_effect_outbox',
          ),
        ),
      ).toEqual([
        {
          id: 1,
          kind: 'delegation.wake',
          payload: '{"_tag":"delegation.wake","delegationId":"dlg-a","settledAt":"2026-01-04T00:00:00.000Z"}',
          status: 'pending',
          attempts: 0,
          available_at: 0,
          dedupe_key: 'delegation.wake:dlg-a:2026-01-04T00:00:00.000Z',
        },
        {
          id: 2,
          kind: 'delegation.wake',
          payload: '{"_tag":"delegation.wake","delegationId":"dlg-b","settledAt":"2026-01-03T00:00:00.000Z"}',
          status: 'pending',
          attempts: 0,
          available_at: 0,
          dedupe_key: 'delegation.wake:dlg-b:2026-01-03T00:00:00.000Z',
        },
      ])
    })
  })
})
