import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 12,
  name: 'persist_agent_config_values',
  up: executeSqliteScript(`
      ALTER TABLE workspace_dispatch_intent ADD COLUMN config_values TEXT NOT NULL DEFAULT '{}';
    `),
}
