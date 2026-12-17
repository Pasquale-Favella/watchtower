import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 22,
  name: 'conversation_forks',
  // ADR 0056. One row per forked chat: the link to the chat and turn it was forked from, and the transcript its first
  // fresh Agent Session is seeded with. The forked Task and Conversation own the row; the source is named, not owned,
  // so a source that goes away leaves a link that reads as unavailable. Every statement tolerates a rerun.
  up: executeSqliteScript(`
      CREATE TABLE IF NOT EXISTS workspace_conversation_fork (
        id TEXT PRIMARY KEY,
        source_task_id TEXT NOT NULL,
        source_conversation_id TEXT NOT NULL,
        source_run_id TEXT NOT NULL,
        task_id TEXT NOT NULL UNIQUE REFERENCES workspace_task(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL UNIQUE REFERENCES workspace_conversation(id) ON DELETE CASCADE,
        context TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS index_conversation_fork_by_source
        ON workspace_conversation_fork (source_conversation_id, created_at);
    `),
}
