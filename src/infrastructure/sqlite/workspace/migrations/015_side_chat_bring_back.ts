import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 15,
  name: 'side_chat_bring_back',
  up: executeSqliteScript(`
      ALTER TABLE workspace_task ADD COLUMN side_chat INTEGER NOT NULL DEFAULT 0 CHECK (side_chat IN (0, 1));
      UPDATE workspace_task SET side_chat = 1 WHERE id LIKE 'side-task:%';
      CREATE INDEX index_tasks_by_project_listed ON workspace_task (project_id, archived, side_chat);
      CREATE TABLE workspace_side_chat_bring_back (
        id TEXT PRIMARY KEY,
        parent_conversation_id TEXT NOT NULL REFERENCES workspace_conversation(id),
        side_chat_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'consumed', 'superseded', 'cancelled')),
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        consumed_run_id TEXT REFERENCES workspace_agent_run(id)
      );
      CREATE UNIQUE INDEX index_side_chat_bring_back_pending
        ON workspace_side_chat_bring_back (parent_conversation_id) WHERE status = 'pending';
      `),
}
