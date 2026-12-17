import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 21,
  name: 'chat_openings',
  // The link from a chat another chat's agent opened (chat_open) to the Run that opened it. The opened chat is an
  // ordinary Task; this row is the only thing that marks it, so both chats can show the link.
  up: executeSqliteScript(`
      CREATE TABLE IF NOT EXISTS workspace_chat_opening (
        opened_task_id TEXT PRIMARY KEY REFERENCES workspace_task(id),
        opened_conversation_id TEXT NOT NULL REFERENCES workspace_conversation(id),
        opener_task_id TEXT NOT NULL REFERENCES workspace_task(id),
        opener_conversation_id TEXT NOT NULL REFERENCES workspace_conversation(id),
        opener_run_id TEXT NOT NULL REFERENCES workspace_agent_run(id),
        depth INTEGER NOT NULL CHECK (depth >= 1),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS workspace_chat_opening_by_opener_run ON workspace_chat_opening(opener_run_id);
      CREATE INDEX IF NOT EXISTS workspace_chat_opening_by_opener_task ON workspace_chat_opening(opener_task_id, created_at DESC);
    `),
}
