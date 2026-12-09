import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as SqlClient from 'effect/sql/SqlClient'

import { transitionAgentRun } from '@/core/domain/execution/lifecycle.js'
import { decodeJson, encode, safeError } from '@/infrastructure/sqlite/workspace/store-support.js'
import {
  agentDriverEventSchema,
  type AgentRun,
  agentRunSchema,
  type AgentRunStatus,
} from '@/shared/schemas/execution.js'
import {
  recordDriverEventCommandSchema,
  workerEpochSchema,
  type WorkspaceExecutionEvent,
  workspaceExecutionEventSchema,
} from '@/shared/schemas/workspace-store.js'

export const decodeRun = decodeJson(agentRunSchema)

export const decodeWorkerEpoch = (epoch: unknown) =>
  Schema.decodeUnknownEffect(workerEpochSchema)(epoch).pipe(
    Effect.mapError(() => safeError('invalid-data', 'Worker epoch must be a positive integer')),
  )

export function appendEvent(
  run: AgentRun,
  kind: WorkspaceExecutionEvent['kind'],
  occurredAt: string,
  data: Readonly<Record<string, unknown>> = {},
) {
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql`
      INSERT INTO workspace_execution_event (schema_version, kind, run_id, task_id, generation, occurred_at, payload)
      VALUES (1, ${kind}, ${run.id}, ${run.taskId}, ${run.generation}, ${occurredAt}, ${encode(data)})
      RETURNING sequence
    `
    return Number(rows[0]?.sequence)
  })
}

export function persistRun(run: AgentRun) {
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`UPDATE workspace_agent_run SET status = ${run.status}, payload = ${encode(run)} WHERE id = ${run.id}`
  })
}

export function transition(
  run: AgentRun,
  status: AgentRunStatus,
  at: string,
  details: Parameters<typeof transitionAgentRun>[3] = {},
) {
  const result = transitionAgentRun(run, status, at, details)
  return result.ok
    ? Effect.succeed(result.run)
    : Effect.fail(safeError('invalid-transition', 'Run transition is not allowed'))
}

export const decodeEventData = (kind: unknown, payload: string) =>
  kind === 'driverEvent'
    ? decodeJson(
        Schema.Struct({ eventId: recordDriverEventCommandSchema.fields.eventId, event: agentDriverEventSchema }),
      )(payload)
    : decodeJson(Schema.Record(Schema.String, Schema.Unknown))(payload)

export const decodeStoredEvent = (row: Record<string, unknown>) =>
  Effect.gen(function* () {
    const data = yield* decodeEventData(row.kind, String(row.payload))
    return yield* Schema.decodeUnknownEffect(workspaceExecutionEventSchema)({
      sequence: Number(row.sequence),
      schemaVersion: Number(row.schema_version),
      kind: row.kind,
      runId: row.run_id,
      taskId: row.task_id,
      generation: Number(row.generation),
      occurredAt: row.occurred_at,
      data,
    }).pipe(Effect.mapError(() => safeError('invalid-data', 'Stored workspace event failed validation')))
  })
