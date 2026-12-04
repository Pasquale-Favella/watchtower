import { executeSqliteScript, type SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'

export const migration: SqliteMigration = {
  version: 5,
  name: 'project_driver_request_state',
  up: executeSqliteScript(`
      CREATE TABLE workspace_driver_request_state (
        run_id TEXT NOT NULL REFERENCES workspace_agent_run(id),
        request_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'resolved', 'expired')),
        PRIMARY KEY (run_id, request_id)
      );
      CREATE INDEX workspace_driver_request_state_by_run ON workspace_driver_request_state(run_id, state);
      WITH request_events AS (
        SELECT run_id, sequence,
          CASE
            WHEN json_extract(payload, '$.event.kind') = 'requestPending'
              THEN json_extract(payload, '$.event.request.requestId')
            ELSE json_extract(payload, '$.event.requestId')
          END AS request_id,
          json_extract(payload, '$.event.kind') AS event_kind
        FROM workspace_execution_event
        WHERE kind = 'driverEvent'
          AND json_extract(payload, '$.event.kind') IN ('requestPending', 'requestResolved')
      ), pending_requests AS (
        SELECT run_id, request_id, MIN(sequence) AS pending_sequence
        FROM request_events
        WHERE event_kind = 'requestPending' AND request_id IS NOT NULL
        GROUP BY run_id, request_id
      )
      INSERT INTO workspace_driver_request_state (run_id, request_id, state)
      SELECT pending.run_id, pending.request_id,
        CASE
          WHEN EXISTS (
            SELECT 1 FROM request_events resolved
            WHERE resolved.run_id = pending.run_id AND resolved.request_id = pending.request_id
              AND resolved.event_kind = 'requestResolved' AND resolved.sequence > pending.pending_sequence
          ) THEN 'resolved'
          WHEN EXISTS (
            SELECT 1 FROM workspace_execution_event terminal
            WHERE terminal.run_id = pending.run_id AND terminal.kind = 'driverEvent'
              AND terminal.sequence > pending.pending_sequence
              AND json_extract(terminal.payload, '$.event.kind') IN ('turnCompleted', 'turnInterrupted', 'turnFailed')
          ) THEN 'expired'
          ELSE 'pending'
        END
      FROM pending_requests pending;
    `),
}
