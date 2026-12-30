import { executeSqliteScript, type SqliteMigration } from '../../sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 24,
  name: 'designs',
  // Every statement must tolerate a rerun (ADR 0056).
  up: executeSqliteScript(`
    CREATE TABLE IF NOT EXISTS workspace_design (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES workspace_project(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS index_design_by_project ON workspace_design (project_id, updated_at);
    CREATE TABLE IF NOT EXISTS workspace_design_page (
      id TEXT PRIMARY KEY,
      design_id TEXT NOT NULL REFERENCES workspace_design(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      position INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS index_design_page_by_design ON workspace_design_page (design_id, position);
    CREATE TABLE IF NOT EXISTS workspace_design_screen (
      id TEXT PRIMARY KEY,
      design_id TEXT NOT NULL REFERENCES workspace_design(id) ON DELETE CASCADE,
      page_id TEXT NOT NULL REFERENCES workspace_design_page(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      x REAL NOT NULL,
      y REAL NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      position INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('draft', 'review', 'approved', 'implemented')),
      version INTEGER NOT NULL,
      approved_version INTEGER,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS index_design_screen_by_design ON workspace_design_screen (design_id, position);
    CREATE INDEX IF NOT EXISTS index_design_screen_by_page ON workspace_design_screen (page_id);
    CREATE TABLE IF NOT EXISTS workspace_design_screen_version (
      screen_id TEXT NOT NULL REFERENCES workspace_design_screen(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      html TEXT NOT NULL,
      author TEXT NOT NULL,
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (screen_id, number)
    );
    CREATE TABLE IF NOT EXISTS workspace_design_screen_thumbnail (
      screen_id TEXT PRIMARY KEY REFERENCES workspace_design_screen(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      webp TEXT NOT NULL
    );
  `),
}
