import * as Effect from 'effect/Effect'

import { executeSqliteScript, type SqliteMigration } from '../../sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 24,
  name: 'schedules',
  // Every statement must tolerate a rerun (ADR 0056).
  up: Effect.gen(function* () {
    yield* executeSqliteScript(`
      CREATE TABLE IF NOT EXISTS workspace_schedule (
        id TEXT PRIMARY KEY,
        timing TEXT NOT NULL,
        action TEXT NOT NULL,
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        revision INTEGER NOT NULL,
        next_due_at INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspace_schedule_run (
        id TEXT PRIMARY KEY,
        schedule_id TEXT NOT NULL REFERENCES workspace_schedule(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL,
        due_at INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued', 'started', 'skipped', 'failed')),
        reason TEXT,
        agent_run_id TEXT,
        created_at TEXT NOT NULL,
        settled_at TEXT
      );
      CREATE INDEX IF NOT EXISTS index_schedule_run_by_schedule
        ON workspace_schedule_run (schedule_id, created_at);
      CREATE TABLE IF NOT EXISTS workspace_director_checked_turn (
        run_id TEXT NOT NULL REFERENCES workspace_agent_run(id) ON DELETE CASCADE,
        director_run_id TEXT NOT NULL REFERENCES workspace_agent_run(id) ON DELETE CASCADE,
        PRIMARY KEY (run_id, director_run_id)
      );
      UPDATE workspace_director_settings SET payload = json_set(payload, '$.checkEveryMinutes', 30)
      WHERE json_valid(payload) AND json_type(payload, '$.checkEveryMinutes') IS NULL;
    `)
  }),
}
