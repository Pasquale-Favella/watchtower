import * as Effect from 'effect/Effect'
import * as SqlClient from 'effect/sql/SqlClient'

import { executeSqliteScript, type SqliteMigration } from '../../sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 23,
  name: 'director',
  // Every statement must tolerate a rerun (ADR 0056).
  up: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const columns = (yield* sql.unsafe('PRAGMA table_info(workspace_message)')) as readonly { readonly name: string }[]
    // SQLite cannot widen a CHECK constraint in place, so the table is rebuilt. No table references it and it has no
    // indexes.
    if (!columns.some(column => column.name === 'director')) {
      yield* executeSqliteScript(`
      CREATE TABLE workspace_message_next (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES workspace_agent_run(id),
        conversation_id TEXT NOT NULL REFERENCES workspace_conversation(id),
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        attachments TEXT NOT NULL DEFAULT '[]',
        origin TEXT NOT NULL DEFAULT 'user' CHECK (origin IN ('user', 'delegation', 'chat', 'director')),
        delegation_id TEXT,
        chat_sender TEXT,
        director TEXT
      );
      INSERT INTO workspace_message_next (id, run_id, conversation_id, role, content, created_at, attachments, origin, delegation_id, chat_sender)
        SELECT id, run_id, conversation_id, role, content, created_at, attachments, origin, delegation_id, chat_sender FROM workspace_message;
      DROP TABLE workspace_message;
      ALTER TABLE workspace_message_next RENAME TO workspace_message;
    `)
    }
    yield* executeSqliteScript(`
      CREATE TABLE IF NOT EXISTS workspace_director_settings (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspace_director_lesson (
        id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspace_director_proposal (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES workspace_task(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL REFERENCES workspace_conversation(id) ON DELETE CASCADE,
        after_run_id TEXT NOT NULL REFERENCES workspace_agent_run(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN ('waiting', 'sent', 'dismissed', 'noted')),
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (conversation_id, after_run_id)
      );
      CREATE INDEX IF NOT EXISTS index_director_proposal_by_status
        ON workspace_director_proposal (status, created_at);
      CREATE INDEX IF NOT EXISTS index_dispatch_intent_by_conversation
        ON workspace_dispatch_intent (conversation_id);
    `)
  }),
}
