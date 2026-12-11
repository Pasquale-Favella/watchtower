import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 16,
  name: 'agent_started_delegated_tasks',
  up: executeSqliteScript(`
      CREATE TABLE workspace_delegation (
        id TEXT PRIMARY KEY,
        command_id TEXT NOT NULL UNIQUE,
        parent_task_id TEXT NOT NULL REFERENCES workspace_task(id),
        parent_conversation_id TEXT NOT NULL REFERENCES workspace_conversation(id),
        parent_run_id TEXT NOT NULL REFERENCES workspace_agent_run(id),
        child_task_id TEXT NOT NULL UNIQUE REFERENCES workspace_task(id),
        child_conversation_id TEXT NOT NULL REFERENCES workspace_conversation(id),
        depth INTEGER NOT NULL CHECK (depth = 1),
        status TEXT NOT NULL,
        wake_state TEXT NOT NULL CHECK (wake_state IN ('notDue', 'pending', 'queued', 'delivered', 'disposed')),
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        settled_at TEXT
      );
      CREATE INDEX IF NOT EXISTS workspace_delegation_by_parent_run ON workspace_delegation(parent_run_id, status);
      CREATE INDEX IF NOT EXISTS workspace_delegation_by_parent_task ON workspace_delegation(parent_task_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS workspace_delegation_wake_due ON workspace_delegation(wake_state) WHERE wake_state = 'pending';
      ALTER TABLE workspace_message ADD COLUMN origin TEXT NOT NULL DEFAULT 'user' CHECK (origin IN ('user', 'delegation'));
      ALTER TABLE workspace_message ADD COLUMN delegation_id TEXT;
    `),
}
