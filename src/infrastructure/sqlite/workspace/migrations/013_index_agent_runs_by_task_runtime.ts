import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 13,
  name: 'index_agent_runs_by_task_runtime',
  up: executeSqliteScript(`
      CREATE INDEX IF NOT EXISTS workspace_agent_run_by_task_runtime
        ON workspace_agent_run(task_id, status, submitted_at DESC, id DESC);
    `),
}
