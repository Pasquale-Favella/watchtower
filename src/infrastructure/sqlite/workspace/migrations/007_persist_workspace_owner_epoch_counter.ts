import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 7,
  name: 'persist_workspace_owner_epoch_counter',
  up: executeSqliteScript(`
      ALTER TABLE workspace_worker_epoch ADD COLUMN allocated_epoch INTEGER NOT NULL DEFAULT 0 CHECK (allocated_epoch >= 0);
      UPDATE workspace_worker_epoch SET allocated_epoch = MAX(
        retired_epoch,
        COALESCE((SELECT MAX(owner_epoch) FROM workspace_dispatch_intent), 0),
        COALESCE((SELECT MAX(CAST(json_extract(payload, '$.ownerEpoch') AS INTEGER)) FROM workspace_request_response_intent WHERE json_valid(payload)), 0),
        COALESCE((SELECT MAX(CAST(json_extract(payload, '$.ownerEpoch') AS INTEGER)) FROM workspace_steer_intent WHERE json_valid(payload)), 0)
      ) WHERE singleton = 1;
    `),
}
