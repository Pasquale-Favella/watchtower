import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 4,
  name: 'persist_driver_event_identity',
  up: executeSqliteScript(`
      CREATE TABLE workspace_driver_event_identity (
        run_id TEXT NOT NULL REFERENCES workspace_agent_run(id),
        event_id TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        sequence INTEGER NOT NULL UNIQUE REFERENCES workspace_execution_event(sequence),
        PRIMARY KEY (run_id, event_id)
      );
    `),
}
