import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 6,
  name: 'durable_workspace_delivery_and_follow_up',
  up: executeSqliteScript(`
      CREATE TABLE workspace_request_response_intent (
        run_id TEXT NOT NULL REFERENCES workspace_agent_run(id),
        request_id TEXT NOT NULL,
        state TEXT NOT NULL,
        payload TEXT NOT NULL,
        PRIMARY KEY (run_id, request_id)
      );
      CREATE INDEX workspace_response_by_state ON workspace_request_response_intent(run_id, state);
      CREATE TABLE workspace_steer_intent (
        command_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES workspace_agent_run(id),
        state TEXT NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE INDEX workspace_steer_by_run ON workspace_steer_intent(run_id, state);
      CREATE TABLE workspace_follow_up_queue (
        position INTEGER PRIMARY KEY AUTOINCREMENT,
        command_id TEXT NOT NULL UNIQUE,
        task_id TEXT NOT NULL REFERENCES workspace_task(id),
        conversation_id TEXT NOT NULL REFERENCES workspace_conversation(id),
        payload TEXT NOT NULL
      );
      CREATE INDEX workspace_queue_by_conversation ON workspace_follow_up_queue(conversation_id, position);
    `),
}
