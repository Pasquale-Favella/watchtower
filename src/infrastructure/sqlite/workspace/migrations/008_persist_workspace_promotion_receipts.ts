import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 8,
  name: 'persist_workspace_promotion_receipts',
  up: executeSqliteScript(`
      ALTER TABLE workspace_command_receipt ADD COLUMN promotion_payload TEXT;
    `),
}
