import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 2,
  name: 'scope_native_session_identity_to_connection',
  up: executeSqliteScript(`
      DROP INDEX IF EXISTS workspace_native_identity;
      CREATE UNIQUE INDEX workspace_native_identity ON workspace_agent_session(driver_id, connection_id, native_session_id) WHERE native_session_id IS NOT NULL;
    `),
}
