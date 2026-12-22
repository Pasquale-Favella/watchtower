import { transitionAgentRun } from '@watchtower/core/domain/execution/lifecycle'
import {
  agentConfigValuesSchema,
  agentDriverEventSchema,
  type AgentRun,
  agentRunSchema,
  type AgentRunStatus,
} from '@watchtower/shared/schemas/execution'
import {
  recordDriverEventCommandSchema,
  workerEpochSchema,
  type WorkspaceExecutionEvent,
  workspaceExecutionEventSchema,
} from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as SqlClient from 'effect/sql/SqlClient'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { decodeInput, decodeJson, encode, safeError } from './store-support.js'

export const decodeRun = decodeJson(agentRunSchema)

const decodeConfigValues = decodeJson(agentConfigValuesSchema)

export const storedConfigValues = Effect.fnUntraced(function* (json: string | null) {
  const configValues = json === null ? {} : yield* decodeConfigValues(json)
  return Object.keys(configValues).length > 0 ? { configValues } : {}
})

export const decodeWorkerEpoch = decodeInput(workerEpochSchema, 'Worker epoch must be a positive integer')

/** The payload stays JSON text because its schema depends on `kind` ({@link decodeEventRow}). */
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

// Untraced: runs once per execution event, too granular for the operational log.
export const appendEvent = Effect.fnUntraced(function* (
  run: AgentRun,
  kind: WorkspaceExecutionEvent['kind'],
  occurredAt: string,
  data: Readonly<Record<string, unknown>> = {},
) {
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

// Untraced: runs on every Run transition.
export const persistRun = Effect.fnUntraced(function* (run: AgentRun) {
  const sql = yield* SqlClient.SqlClient
  yield* sql`UPDATE workspace_agent_run SET status = ${run.status}, payload = ${encode(run)} WHERE id = ${run.id}`
})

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

export const decodeEventRow = Effect.fnUntraced(function* ({ payload, ...columns }: ExecutionEventRow) {
  const data = yield* decodeEventData(columns.kind, payload)
  return yield* decodeExecutionEvent({ ...columns, data })
})
