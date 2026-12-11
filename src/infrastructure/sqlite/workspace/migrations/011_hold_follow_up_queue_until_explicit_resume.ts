import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 11,
  name: 'hold_follow_up_queue_until_explicit_resume',
  up: executeSqliteScript(`
      ALTER TABLE workspace_follow_up_queue ADD COLUMN held INTEGER NOT NULL DEFAULT 0 CHECK (held IN (0, 1));
    `),
}
