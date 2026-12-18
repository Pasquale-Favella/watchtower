import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 10,
  name: 'persist_run_access_mode',
  up: executeSqliteScript(`
      ALTER TABLE workspace_dispatch_intent ADD COLUMN access_mode TEXT NOT NULL DEFAULT 'approval-required';
    `),
}
