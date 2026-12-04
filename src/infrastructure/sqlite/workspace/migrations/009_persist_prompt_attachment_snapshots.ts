import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 9,
  name: 'persist_prompt_attachment_snapshots',
  up: executeSqliteScript(`
      ALTER TABLE workspace_dispatch_intent ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE workspace_message ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE workspace_agent_session ADD COLUMN capabilities TEXT;
    `),
}
