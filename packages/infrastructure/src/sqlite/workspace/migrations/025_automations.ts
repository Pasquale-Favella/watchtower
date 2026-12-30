import * as Effect from 'effect/Effect'

import { executeSqliteScript, type SqliteMigration } from '../../sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 25,
  name: 'automations',
  // Every statement must tolerate a rerun (ADR 0056).
  up: Effect.gen(function* () {
    yield* executeSqliteScript(`
      CREATE TABLE IF NOT EXISTS workspace_automation (
        id TEXT PRIMARY KEY REFERENCES workspace_schedule(id) ON DELETE CASCADE,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `)
  }),
}
