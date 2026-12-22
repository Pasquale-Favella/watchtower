import { executeSqliteScript, type SqliteMigration } from '../../sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 20,
  name: 'workspace_effect_outbox',
  // `dedupe_key` is unique among pending rows only, so a claimed row never swallows a new request for the same
  // effect. Pending wakes are copied in with the key `enqueueWake` uses. Every statement must tolerate a rerun (ADR
  // 0052).
  up: executeSqliteScript(`
      CREATE TABLE IF NOT EXISTS workspace_effect_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'done', 'dead')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        available_at INTEGER NOT NULL DEFAULT 0,
        claimed_by INTEGER,
        last_error TEXT,
        created_at TEXT NOT NULL,
        dedupe_key TEXT
      );
      CREATE INDEX IF NOT EXISTS workspace_effect_outbox_due ON workspace_effect_outbox (status, available_at, id);
      CREATE UNIQUE INDEX IF NOT EXISTS workspace_effect_outbox_pending_dedupe
        ON workspace_effect_outbox (dedupe_key) WHERE status = 'pending' AND dedupe_key IS NOT NULL;
      INSERT INTO workspace_effect_outbox (kind, payload, status, attempts, available_at, created_at, dedupe_key)
        SELECT 'delegation.wake', json_object('_tag', 'delegation.wake', 'delegationId', id, 'settledAt', settled_at),
          'pending', 0, 0, settled_at, 'delegation.wake:' || id || ':' || settled_at
        FROM workspace_delegation d WHERE wake_state = 'pending' AND settled_at IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM workspace_effect_outbox o WHERE o.dedupe_key = 'delegation.wake:' || d.id || ':' || d.settled_at
          )
        ORDER BY created_at, id;
    `),
}
