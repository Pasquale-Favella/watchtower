import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as SqlClient from 'effect/sql/SqlClient'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { transitionAgentRun } from '@/core/domain/execution/lifecycle.js'
import { decodeInput, decodeJson, encode, safeError } from '@/infrastructure/sqlite/workspace/store-support.js'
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

export const decodeWorkerEpoch = decodeInput(workerEpochSchema, 'Worker epoch must be a positive integer')

/**
 * A `workspace_execution_event` row, read with the columns aliased to camelCase:
 * `SELECT sequence, schema_version AS "schemaVersion", kind, run_id AS "runId", task_id AS "taskId", generation,
 * occurred_at AS "occurredAt", payload`. The payload stays JSON text: its schema depends on `kind`
 * ({@link decodeEventRow}). A row that fails this schema maps to {@link storedEventError}.
 */
export const executionEventRow = Schema.Struct({
  sequence: Schema.Number,
  schemaVersion: Schema.Number,
  kind: Schema.String,
  runId: Schema.String,
  taskId: Schema.String,
  generation: Schema.Number,
  occurredAt: Schema.String,
  payload: Schema.String,
})
export type ExecutionEventRow = typeof executionEventRow.Type

export const storedEventError = 'Stored workspace event failed validation'

const sequenceRow = Schema.Struct({ sequence: Schema.Number })

export function appendEvent(
  run: AgentRun,
  kind: WorkspaceExecutionEvent['kind'],
  occurredAt: string,
  data: Readonly<Record<string, unknown>> = {},
) {
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const insertEvent = SqlSchema.findOne({
      Request: Schema.Void,
      Result: sequenceRow,
      execute: () => sql`
        INSERT INTO workspace_execution_event (schema_version, kind, run_id, task_id, generation, occurred_at, payload)
        VALUES (1, ${kind}, ${run.id}, ${run.taskId}, ${run.generation}, ${occurredAt}, ${encode(data)})
        RETURNING sequence
      `,
    })
    const { sequence } = yield* insertEvent(undefined)
    return sequence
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

const decodeExecutionEvent = decodeInput(workspaceExecutionEventSchema, storedEventError)

/** Builds the stored event of a row read through {@link executionEventRow}. */
export const decodeEventRow = Effect.fnUntraced(function* ({ payload, ...columns }: ExecutionEventRow) {
  const data = yield* decodeEventData(columns.kind, payload)
  return yield* decodeExecutionEvent({ ...columns, data })
})

/**
 * Builds the stored event of an untyped snake_case `workspace_execution_event` row. Kept for the modules that do not
 * read events through {@link executionEventRow} yet; new readers use {@link decodeEventRow}.
 */
export const decodeStoredEvent = (row: Record<string, unknown>) =>
  Effect.gen(function* () {
    const data = yield* decodeEventData(row.kind, String(row.payload))
    return yield* decodeExecutionEvent({
      sequence: Number(row.sequence),
      schemaVersion: Number(row.schema_version),
      kind: row.kind,
      runId: row.run_id,
      taskId: row.task_id,
      generation: Number(row.generation),
      occurredAt: row.occurred_at,
      data,
    })
  })
