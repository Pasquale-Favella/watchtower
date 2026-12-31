import { executeSqliteScript, type SqliteMigration } from '../../sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 25,
  name: 'design_library',
  // Every statement must tolerate a rerun (ADR 0056).
  up: executeSqliteScript(`
    CREATE TABLE IF NOT EXISTS workspace_design_tokens (
      project_id TEXT PRIMARY KEY REFERENCES workspace_project(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      same_since INTEGER NOT NULL,
      tokens TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workspace_design_component (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES workspace_project(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      labels TEXT NOT NULL,
      revision INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      removed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS index_design_component_by_project ON workspace_design_component (project_id);
    CREATE TABLE IF NOT EXISTS workspace_design_component_revision (
      component_id TEXT NOT NULL REFERENCES workspace_design_component(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      author TEXT NOT NULL,
      created_at TEXT NOT NULL,
      content TEXT NOT NULL,
      PRIMARY KEY (component_id, number)
    );
    CREATE TABLE IF NOT EXISTS workspace_design_screen_use (
      screen_id TEXT NOT NULL REFERENCES workspace_design_screen(id) ON DELETE CASCADE,
      component_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      count INTEGER NOT NULL,
      PRIMARY KEY (screen_id, component_id, revision)
    );
    CREATE INDEX IF NOT EXISTS index_design_screen_use_by_component ON workspace_design_screen_use (component_id);
  `),
}
