import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 2,
  name: 'index_session_detail_reads',
  // Session detail reads look up sessions and their turns by session id alone.
  up: executeSqliteScript(`
      CREATE INDEX IF NOT EXISTS idx_ledger_session_session ON ledger_session(session_id);
      CREATE INDEX IF NOT EXISTS idx_ledger_turn_session_turn ON ledger_turn(session_id, turn_index);
    `),
}
