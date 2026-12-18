import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 14,
  name: 'index_execution_events_by_task_activity',
  up: executeSqliteScript(`
      CREATE INDEX IF NOT EXISTS workspace_execution_event_by_task_activity
        ON workspace_execution_event(task_id, occurred_at DESC);
    `),
}
