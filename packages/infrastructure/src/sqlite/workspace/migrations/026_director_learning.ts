import * as Effect from 'effect/Effect'

import { executeSqliteScript, type SqliteMigration } from '../../sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 26,
  name: 'director_learning',
  // Every statement must tolerate a rerun (ADR 0056).
  up: Effect.gen(function* () {
    // Neither table references the chats: what was read and what was rejected must outlive them.
    yield* executeSqliteScript(`
      CREATE TABLE IF NOT EXISTS workspace_director_reading (
        run_id TEXT PRIMARY KEY,
        finished INTEGER NOT NULL CHECK (finished IN (0, 1)),
        payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspace_director_suggestion (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('waiting', 'approved', 'rejected')),
        payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS index_director_suggestion_by_status
        ON workspace_director_suggestion (status);
      CREATE INDEX IF NOT EXISTS index_workspace_execution_event_by_user_message
        ON workspace_execution_event (task_id, sequence) WHERE kind IN ('runQueued', 'steerRecorded');
    `)
  }),
}
