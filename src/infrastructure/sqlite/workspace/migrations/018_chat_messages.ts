import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 18,
  name: 'chat_messages',
  // SQLite cannot widen a CHECK constraint in place, so the message table is rebuilt with the `chat` origin and the
  // sender column. No table references workspace_message and it has no indexes of its own.
  up: executeSqliteScript(`
      CREATE TABLE workspace_message_next (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES workspace_agent_run(id),
        conversation_id TEXT NOT NULL REFERENCES workspace_conversation(id),
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        attachments TEXT NOT NULL DEFAULT '[]',
        origin TEXT NOT NULL DEFAULT 'user' CHECK (origin IN ('user', 'delegation', 'chat')),
        delegation_id TEXT,
        chat_sender TEXT
      );
      INSERT INTO workspace_message_next (id, run_id, conversation_id, role, content, created_at, attachments, origin, delegation_id)
        SELECT id, run_id, conversation_id, role, content, created_at, attachments, origin, delegation_id FROM workspace_message;
      DROP TABLE workspace_message;
      ALTER TABLE workspace_message_next RENAME TO workspace_message;
    `),
}
