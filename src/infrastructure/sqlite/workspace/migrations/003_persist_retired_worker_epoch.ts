import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 3,
  name: 'persist_retired_worker_epoch',
  up: executeSqliteScript(`
      CREATE TABLE workspace_worker_epoch (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), retired_epoch INTEGER NOT NULL CHECK (retired_epoch >= 0));
      INSERT INTO workspace_worker_epoch (singleton, retired_epoch) VALUES (1, 0);
    `),
}
