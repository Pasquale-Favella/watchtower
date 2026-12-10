// The ledger schema a fresh database reaches after every migration in `ledger/migrations/registry.ts`, captured from
// `sqlite_master` (SQL with whitespace collapsed) and the migration journal. A migration change that alters either is a
// schema change for every user: update this fixture in the same change, on purpose.
export const ledgerSchemaSnapshot = [
  {
    type: 'index',
    name: 'idx_ledger_call_model',
    tbl_name: 'ledger_call',
    sql: 'CREATE INDEX idx_ledger_call_model ON ledger_call(model)',
  },
  {
    type: 'index',
    name: 'idx_ledger_call_project',
    tbl_name: 'ledger_call',
    sql: 'CREATE INDEX idx_ledger_call_project ON ledger_call(project)',
  },
  {
    type: 'index',
    name: 'idx_ledger_call_provider',
    tbl_name: 'ledger_call',
    sql: 'CREATE INDEX idx_ledger_call_provider ON ledger_call(provider)',
  },
  {
    type: 'index',
    name: 'idx_ledger_call_session',
    tbl_name: 'ledger_call',
    sql: 'CREATE INDEX idx_ledger_call_session ON ledger_call(session_id)',
  },
  {
    type: 'index',
    name: 'idx_ledger_call_timestamp',
    tbl_name: 'ledger_call',
    sql: 'CREATE INDEX idx_ledger_call_timestamp ON ledger_call(timestamp)',
  },
  {
    type: 'index',
    name: 'idx_ledger_session_session',
    tbl_name: 'ledger_session',
    sql: 'CREATE INDEX idx_ledger_session_session ON ledger_session(session_id)',
  },
  {
    type: 'index',
    name: 'idx_ledger_turn_session_turn',
    tbl_name: 'ledger_turn',
    sql: 'CREATE INDEX idx_ledger_turn_session_turn ON ledger_turn(session_id, turn_index)',
  },
  {
    type: 'index',
    name: 'sqlite_autoindex_currency_rate_1',
    tbl_name: 'currency_rate',
    sql: null,
  },
  {
    type: 'index',
    name: 'sqlite_autoindex_ledger_call_1',
    tbl_name: 'ledger_call',
    sql: null,
  },
  {
    type: 'index',
    name: 'sqlite_autoindex_ledger_session_1',
    tbl_name: 'ledger_session',
    sql: null,
  },
  {
    type: 'index',
    name: 'sqlite_autoindex_ledger_source_1',
    tbl_name: 'ledger_source',
    sql: null,
  },
  {
    type: 'index',
    name: 'sqlite_autoindex_ledger_turn_1',
    tbl_name: 'ledger_turn',
    sql: null,
  },
  {
    type: 'index',
    name: 'sqlite_autoindex_model_alias_1',
    tbl_name: 'model_alias',
    sql: null,
  },
  {
    type: 'index',
    name: 'sqlite_autoindex_price_override_1',
    tbl_name: 'price_override',
    sql: null,
  },
  {
    type: 'index',
    name: 'sqlite_autoindex_skills_dismissal_config_1',
    tbl_name: 'skills_dismissal_config',
    sql: null,
  },
  {
    type: 'table',
    name: 'currency_rate',
    tbl_name: 'currency_rate',
    sql: 'CREATE TABLE currency_rate ( code TEXT PRIMARY KEY, symbol TEXT NOT NULL, rate REAL NOT NULL, updated_at TEXT NOT NULL )',
  },
  {
    type: 'table',
    name: 'display_currency_config',
    tbl_name: 'display_currency_config',
    sql: "CREATE TABLE display_currency_config ( id INTEGER PRIMARY KEY CHECK (id = 1), code TEXT NOT NULL DEFAULT 'USD' )",
  },
  {
    type: 'table',
    name: 'ledger_call',
    tbl_name: 'ledger_call',
    sql: "CREATE TABLE ledger_call ( source_id INTEGER NOT NULL REFERENCES ledger_source(id), session_id TEXT NOT NULL, turn_index INTEGER NOT NULL, call_index INTEGER NOT NULL, dedup_key TEXT, provider TEXT NOT NULL, model TEXT NOT NULL, timestamp TEXT NOT NULL, speed TEXT NOT NULL DEFAULT 'standard', project TEXT, project_path TEXT, working_directory TEXT, base_cost_usd REAL NOT NULL, is_estimated INTEGER NOT NULL DEFAULT 0, savings_usd REAL NOT NULL DEFAULT 0, savings_baseline_model TEXT, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0, cache_read_input_tokens INTEGER NOT NULL DEFAULT 0, cached_input_tokens INTEGER NOT NULL DEFAULT 0, reasoning_tokens INTEGER NOT NULL DEFAULT 0, web_search_requests INTEGER NOT NULL DEFAULT 0, cache_creation_one_hour_tokens INTEGER NOT NULL DEFAULT 0, agent_type TEXT, tools_json TEXT NOT NULL DEFAULT '[]', mcp_tools_json TEXT NOT NULL DEFAULT '[]', skills_json TEXT NOT NULL DEFAULT '[]', subagent_types_json TEXT NOT NULL DEFAULT '[]', bash_commands_json TEXT NOT NULL DEFAULT '[]', tool_sequence_json TEXT NOT NULL DEFAULT '[]', loc_added INTEGER, loc_removed INTEGER, interrupted INTEGER NOT NULL DEFAULT 0, user_modified INTEGER NOT NULL DEFAULT 0, tool_errors INTEGER NOT NULL DEFAULT 0, edit_failed INTEGER NOT NULL DEFAULT 0, call_key TEXT GENERATED ALWAYS AS (COALESCE(dedup_key, printf('%d:%d', turn_index, call_index))) STORED, UNIQUE (source_id, session_id, call_key) )",
  },
  {
    type: 'table',
    name: 'ledger_mcp_config',
    tbl_name: 'ledger_mcp_config',
    sql: "CREATE TABLE ledger_mcp_config ( id INTEGER PRIMARY KEY CHECK (id = 1), startup_mode TEXT NOT NULL DEFAULT 'on-demand' )",
  },
  {
    type: 'table',
    name: 'ledger_session',
    tbl_name: 'ledger_session',
    sql: "CREATE TABLE ledger_session ( source_id INTEGER NOT NULL REFERENCES ledger_source(id), session_id TEXT NOT NULL, project TEXT, project_path TEXT, working_directory TEXT, canonical_project TEXT, canonical_cwd TEXT, agent_type TEXT, title TEXT, pr_links_json TEXT NOT NULL DEFAULT '[]', is_sidechain INTEGER NOT NULL DEFAULT 0, parent_session_id TEXT, agent_spawn_links_json TEXT NOT NULL DEFAULT '{}', mcp_inventory_json TEXT NOT NULL DEFAULT '[]', ambiguous_spawn_agent_ids_json TEXT NOT NULL DEFAULT '[]', ever_had_branch INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (source_id, session_id) )",
  },
  {
    type: 'table',
    name: 'ledger_source',
    tbl_name: 'ledger_source',
    sql: 'CREATE TABLE ledger_source ( id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT NOT NULL, env_fingerprint TEXT NOT NULL, file_path TEXT NOT NULL, repo_url TEXT, project TEXT, fingerprint_dev INTEGER, fingerprint_ino INTEGER, fingerprint_mtime_ms REAL, fingerprint_size_bytes INTEGER, last_ported_at TEXT, UNIQUE (provider, env_fingerprint, file_path) )',
  },
  {
    type: 'table',
    name: 'ledger_turn',
    tbl_name: 'ledger_turn',
    sql: "CREATE TABLE ledger_turn ( source_id INTEGER NOT NULL REFERENCES ledger_source(id), session_id TEXT NOT NULL, turn_index INTEGER NOT NULL, timestamp TEXT NOT NULL, user_message TEXT, git_branch TEXT, pr_refs_json TEXT NOT NULL DEFAULT '[]', spawn_tool_use_ids_json TEXT NOT NULL DEFAULT '[]', category TEXT NOT NULL, sub_category TEXT, retries INTEGER NOT NULL DEFAULT 0, has_edits INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (source_id, session_id, turn_index) )",
  },
  {
    type: 'table',
    name: 'model_alias',
    tbl_name: 'model_alias',
    sql: 'CREATE TABLE model_alias ( model TEXT PRIMARY KEY, alias_of TEXT NOT NULL )',
  },
  {
    type: 'table',
    name: 'price_override',
    tbl_name: 'price_override',
    sql: 'CREATE TABLE price_override ( model TEXT PRIMARY KEY, input_price_per_million REAL NOT NULL, output_price_per_million REAL NOT NULL )',
  },
  {
    type: 'table',
    name: 'refresh_cadence_config',
    tbl_name: 'refresh_cadence_config',
    sql: "CREATE TABLE refresh_cadence_config ( id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL DEFAULT '1m' )",
  },
  {
    type: 'table',
    name: 'skills_dismissal_config',
    tbl_name: 'skills_dismissal_config',
    sql: 'CREATE TABLE skills_dismissal_config ( source TEXT NOT NULL, name TEXT NOT NULL, reason TEXT NOT NULL, created TEXT NOT NULL, PRIMARY KEY (source, name) )',
  },
  {
    type: 'table',
    name: 'sqlite_sequence',
    tbl_name: 'sqlite_sequence',
    sql: 'CREATE TABLE sqlite_sequence(name,seq)',
  },
  {
    type: 'table',
    name: 'watchtower_sql_migrations',
    tbl_name: 'watchtower_sql_migrations',
    sql: 'CREATE TABLE "watchtower_sql_migrations" ( migration_id integer PRIMARY KEY NOT NULL, created_at datetime NOT NULL DEFAULT current_timestamp, name VARCHAR(255) NOT NULL )',
  },
]

export const ledgerMigrationJournalSnapshot = [
  {
    migration_id: 1,
    name: 'initial_ledger_schema',
  },
  {
    migration_id: 2,
    name: 'index_session_detail_reads',
  },
]
