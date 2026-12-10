import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { delegationStatusFromRun, isSettledDelegationStatus } from '@/core/domain/delegation/status.js'
import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import type { Outbox } from '@/infrastructure/sqlite/workspace/outbox.js'
import { boundedItems } from '@/infrastructure/sqlite/workspace/read-paging.js'
import { matchesReceipt, receiptFingerprint, type Receipts } from '@/infrastructure/sqlite/workspace/receipts.js'
import {
  decodeInput,
  decodeJson,
  encode,
  orInvalidData,
  payloadColumn,
  safeError,
  storedData,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import {
  type DelegationList,
  delegationPendingRequestSchema,
  type DelegationRecord,
  delegationRecordSchema,
} from '@/shared/schemas/delegation.js'
import { type AgentRun, agentRunStatusSchema } from '@/shared/schemas/execution.js'
import {
  createDelegationCommandSchema,
  delegationQuerySchema,
  delegationReceiptSchema,
  type ReopenDelegationCommand,
  reopenDelegationCommandSchema,
  type SetDelegationPendingRequestCommand,
  setDelegationPendingRequestCommandSchema,
  type SetDelegationWakeCommand,
  setDelegationWakeCommandSchema,
  type SettleDelegationCommand,
  settleDelegationCommandSchema,
  WORKSPACE_STORE_READ_BYTE_CAPACITY,
} from '@/shared/schemas/workspace-store.js'

const decodeCreateCommand = decodeInput(createDelegationCommandSchema, 'Delegation command is invalid')
const decodeQuery = decodeInput(delegationQuerySchema, 'Delegation query is invalid')
const decodeSettleCommand = decodeInput(settleDelegationCommandSchema, 'Delegation settlement is invalid')
const decodeWakeCommand = decodeInput(setDelegationWakeCommandSchema, 'Delegation wake command is invalid')
const decodePendingRequestCommand = decodeInput(
  setDelegationPendingRequestCommandSchema,
  'Delegation request command is invalid',
)
const decodeReopenCommand = decodeInput(reopenDelegationCommandSchema, 'Delegation reopen command is invalid')

// Row schemas of this module's queries. Columns are aliased to camelCase in SQL so a row decodes straight into them.
const delegationRow = payloadColumn(delegationRecordSchema)
// A listed page reads one probe row past the limit to report truncation; only the page itself is decoded.
const rawPayloadRow = Schema.Struct({ payload: Schema.String })
const decodeDelegationPayloads = Schema.decodeEffect(Schema.Array(Schema.fromJsonString(delegationRecordSchema)))
// json_extract of a JSON boolean reads 1/0, and NULL when the flag is absent.
const coachFlag = Schema.NullOr(Schema.Number)
const createParentRow = Schema.Struct({
  status: Schema.String,
  taskId: Schema.String,
  conversationId: Schema.NullOr(Schema.String),
  coach: coachFlag,
})
const parentRunRow = Schema.Struct({ status: Schema.String, taskId: Schema.String })
const depthRow = Schema.Struct({ depth: Schema.Number })
const projectCoachRow = Schema.Struct({ coach: coachFlag })
const runStatusRow = Schema.Struct({ status: agentRunStatusSchema })
const nullableText = Schema.NullOr(Schema.String)
const listRequest = Schema.Struct({
  parentRunId: nullableText,
  parentTaskId: nullableText,
  activeOnly: Schema.BooleanFromBit,
  wakeState: nullableText,
  visibility: nullableText,
  beforeCreatedAt: nullableText,
  beforeId: nullableText,
  limit: Schema.Number,
})
const dueWakesRequest = Schema.Struct({ afterCreatedAt: nullableText, afterId: nullableText, limit: Schema.Number })

export function makeDelegations(
  ctx: WorkspaceStoreContext,
  deps: Pick<Receipts, 'lookupReceipt'> & Pick<Outbox, 'enqueueOutboxEffect'>,
) {
  const { sql, guard } = ctx
  const { lookupReceipt, enqueueOutboxEffect } = deps

  /** One pending wake entry per Delegation; the handler reads the record, so a later request adds nothing. */
  const enqueueWake = (delegationId: string, settledAt: string, occurredAt: string) =>
    enqueueOutboxEffect(
      { _tag: 'delegation.wake', delegationId: delegationId as DelegationRecord['id'], settledAt },
      occurredAt,
      `delegation.wake:${delegationId}`,
    )

  // Delegation rows keep hot columns (status, wake state, settlement) in step with the decoded payload.
  const ACTIVE_PARENT_STATUSES = ['starting', 'running', 'awaitingInput']

  const findDelegation = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: delegationRow,
    execute: delegationId => sql`SELECT payload FROM workspace_delegation WHERE id = ${delegationId}`,
  })

  const findDelegationByChildTask = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: delegationRow,
    execute: childTaskId => sql`SELECT payload FROM workspace_delegation WHERE child_task_id = ${childTaskId}`,
  })

  const findLiveDelegationOfRun = SqlSchema.findOneOption({
    Request: Schema.Struct({ taskId: Schema.String, runId: Schema.String }),
    Result: delegationRow,
    execute: ({ taskId, runId }) => sql`
      SELECT payload FROM workspace_delegation
      WHERE child_task_id = ${taskId} AND settled_at IS NULL AND json_extract(payload, '$.childRunId') = ${runId}
    `,
  })

  const findPendingRequest = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: delegationPendingRequestSchema,
    execute: runId => sql`
      SELECT json_extract(e.payload, '$.event.request.kind') AS kind, r.request_id AS "requestId"
      FROM workspace_execution_event e JOIN workspace_driver_request_state r
        ON r.run_id = e.run_id AND r.request_id = json_extract(e.payload, '$.event.request.requestId')
      WHERE e.run_id = ${runId} AND e.kind = 'driverEvent'
        AND json_extract(e.payload, '$.event.kind') = 'requestPending' AND r.state = 'pending'
      ORDER BY e.sequence DESC LIMIT 1
    `,
  })

  const findCreateParent = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: createParentRow,
    execute: parentRunId => sql`
      SELECT r.status, r.task_id AS "taskId", i.conversation_id AS "conversationId",
        json_extract(p.payload, '$.isCoach') AS coach
      FROM workspace_agent_run r
      JOIN workspace_task t ON t.id = r.task_id
      JOIN workspace_project p ON p.id = t.project_id
      LEFT JOIN workspace_dispatch_intent i ON i.run_id = r.id
      WHERE r.id = ${parentRunId}
    `,
  })

  const findParentDepth = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: depthRow,
    execute: parentTaskId => sql`SELECT depth FROM workspace_delegation WHERE child_task_id = ${parentTaskId}`,
  })

  const findProjectCoach = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: projectCoachRow,
    execute: projectId => sql`
      SELECT json_extract(payload, '$.isCoach') AS coach
      FROM workspace_project WHERE id = ${projectId}
    `,
  })

  const findRunStatus = SqlSchema.findOneOption({
    Request: nullableText,
    Result: runStatusRow,
    execute: runId => sql`SELECT status FROM workspace_agent_run WHERE id = ${runId}`,
  })

  const findParentRun = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: parentRunRow,
    execute: parentRunId => sql`SELECT status, task_id AS "taskId" FROM workspace_agent_run WHERE id = ${parentRunId}`,
  })

  const loadDelegation = Effect.fnUntraced(function* (delegationId: string) {
    const row = yield* storedData(findDelegation(delegationId))
    return Option.isSome(row) ? row.value.payload : null
  })

  const saveDelegation = (record: DelegationRecord) =>
    sql`UPDATE workspace_delegation SET status = ${record.status}, wake_state = ${record.wakeState}, settled_at = ${record.settledAt}, payload = ${encode(record)} WHERE id = ${record.id}`

  function clearDelegationRequest(record: DelegationRecord): DelegationRecord {
    if (record.pendingRequest === null && record.status !== 'waiting') return record
    return { ...record, status: record.status === 'waiting' ? 'running' : record.status, pendingRequest: null }
  }

  // Keep the indexed status and request mirror in the same transaction as the child Run change.
  const syncDelegationLiveState = Effect.fnUntraced(function* (run: AgentRun, requestChanged = false) {
    const status = delegationStatusFromRun({ runStatus: run.status, cancelRequested: false, pendingRequest: false })

    const row = yield* storedData(findLiveDelegationOfRun({ taskId: run.taskId, runId: run.id }))
    if (Option.isNone(row)) return
    const current = row.value.payload
    if (isSettledDelegationStatus(status)) {
      const cleared = clearDelegationRequest(current)
      if (cleared !== current) yield* saveDelegation(cleared)
      return
    }

    let pendingRequest = current.pendingRequest
    if (requestChanged) {
      const pending = yield* findPendingRequest(run.id).pipe(orInvalidData('Stored Delegation request is invalid'))
      pendingRequest = Option.getOrNull(pending)
    }
    const nextStatus = delegationStatusFromRun({
      runStatus: run.status,
      cancelRequested: current.cancelRequestedAt !== null,
      pendingRequest: pendingRequest !== null,
    })
    if (nextStatus !== current.status || requestChanged)
      yield* saveDelegation({ ...current, status: nextStatus, pendingRequest })
  })

  const createDelegation: WorkspaceStore['Service']['createDelegation'] = command =>
    guard(
      Effect.gen(function* () {
        yield* decodeCreateCommand(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { key: commandKey, prior } = yield* lookupReceipt(command.commandId)
            if (prior[0]) {
              if (!matchesReceipt(String(prior[0].fingerprint), 'createDelegation', command))
                return yield* Effect.fail(
                  safeError('command-conflict', 'Command ID was already used with different input'),
                )
              const saved = yield* decodeJson(delegationReceiptSchema)(String(prior[0].payload))
              return { ...saved, replayed: true }
            }
            const parents = yield* findCreateParent(command.parentRunId)
            if (
              Option.isNone(parents) ||
              parents.value.taskId !== command.parentTaskId ||
              parents.value.conversationId !== command.parentConversationId
            )
              return yield* Effect.fail(safeError('not-found', 'Parent Run does not exist for this Task'))
            const parent = parents.value
            if (!ACTIVE_PARENT_STATUSES.includes(parent.status))
              return yield* Effect.fail(safeError('invalid-transition', 'Parent Run is not active'))
            const parentLink = yield* findParentDepth(command.parentTaskId)
            const depth = Option.isSome(parentLink) ? parentLink.value.depth + 1 : 1
            if (depth !== command.record.depth || depth > command.limits.maxDepth)
              return yield* Effect.fail(safeError('admission-conflict', 'Delegation depth limit reached'))
            const project = yield* findProjectCoach(command.task.projectId)
            if (Option.isNone(project)) return yield* safeError('not-found', 'Project does not exist')
            if (parent.coach === 1 || project.value.coach === 1)
              return yield* safeError('membership-conflict', 'Coach cannot participate in delegation')
            const task = { ...command.task, status: 'open', updatedAt: command.task.createdAt }
            yield* sql`INSERT INTO workspace_task (id, project_id, archived, payload) VALUES (${task.id}, ${task.projectId}, 0, ${encode(task)})`
            yield* sql`INSERT INTO workspace_conversation (id, task_id, payload) VALUES (${command.conversation.id}, ${task.id}, ${encode({ ...command.conversation, taskId: task.id })})`
            const record = command.record
            yield* sql`
              INSERT INTO workspace_delegation (id, command_id, parent_task_id, parent_conversation_id, parent_run_id, child_task_id, child_conversation_id, depth, status, wake_state, payload, created_at, settled_at)
              VALUES (${record.id}, ${command.commandId}, ${record.parentTaskId}, ${record.parentConversationId}, ${record.parentRunId}, ${record.childTaskId}, ${record.childConversationId}, ${record.depth}, ${record.status}, ${record.wakeState}, ${encode(record)}, ${record.createdAt}, NULL)
            `
            const result = {
              commandId: command.commandId,
              delegationId: record.id,
              replayed: false,
              acceptedAt: command.issuedAt,
            }
            yield* sql`INSERT INTO workspace_command_receipt (command_id, fingerprint, payload) VALUES (${commandKey}, ${receiptFingerprint('createDelegation', command)}, ${encode(result)})`
            return result
          }),
        )
      }),
    )

  const getDelegation: WorkspaceStore['Service']['getDelegation'] = delegationId => guard(loadDelegation(delegationId))

  const getDelegationByChildTask: WorkspaceStore['Service']['getDelegationByChildTask'] = childTaskId =>
    guard(
      Effect.gen(function* () {
        const row = yield* storedData(findDelegationByChildTask(childTaskId))
        return Option.isSome(row) ? row.value.payload : null
      }),
    )

  const listedDelegations = sql`NOT EXISTS (
    SELECT 1 FROM workspace_task t JOIN workspace_project p ON p.id = t.project_id
    WHERE t.id IN (d.parent_task_id, d.child_task_id) AND json_extract(p.payload, '$.isCoach') = 1
  )`

  const findListedDelegations = SqlSchema.findAll({
    Request: listRequest,
    Result: rawPayloadRow,
    // The request is encoded before `execute`, so `activeOnly` arrives as the stored 0/1.
    execute: request => sql`
      SELECT payload FROM workspace_delegation d
      WHERE ${listedDelegations} AND (${request.parentRunId} IS NULL OR parent_run_id = ${request.parentRunId})
        AND (${request.parentTaskId} IS NULL OR parent_task_id = ${request.parentTaskId})
        AND (${request.activeOnly} = 0 OR settled_at IS NULL)
        AND (${request.wakeState} IS NULL OR wake_state = ${request.wakeState})
        AND (${request.visibility} IS NOT 'current' OR settled_at IS NULL OR wake_state IN ('pending', 'queued'))
        AND (${request.visibility} IS NOT 'history' OR (settled_at IS NOT NULL AND wake_state NOT IN ('pending', 'queued')))
        AND (${request.beforeCreatedAt} IS NULL OR (created_at, id) < (${request.beforeCreatedAt}, ${request.beforeId}))
      ORDER BY created_at DESC, id DESC
      LIMIT ${request.limit}
    `,
  })

  const findDueDelegationWakes = SqlSchema.findAll({
    Request: dueWakesRequest,
    Result: delegationRow,
    execute: ({ afterCreatedAt, afterId, limit }) => sql`
      SELECT payload FROM workspace_delegation d
      WHERE wake_state = 'pending' AND ${listedDelegations}
        AND (${afterCreatedAt} IS NULL OR (created_at, id) > (${afterCreatedAt}, ${afterId}))
      ORDER BY created_at, id LIMIT ${limit}
    `,
  })

  const listDelegations: WorkspaceStore['Service']['listDelegations'] = query =>
    guard(
      Effect.gen(function* () {
        const request = yield* decodeQuery(query)
        const limit = request.limit ?? 50
        const rows = yield* findListedDelegations({
          parentRunId: request.parentRunId ?? null,
          parentTaskId: request.parentTaskId ?? null,
          activeOnly: request.activeOnly === true,
          wakeState: request.wakeState ?? null,
          visibility: request.visibility ?? null,
          beforeCreatedAt: request.before?.createdAt ?? null,
          beforeId: request.before?.id ?? null,
          limit: limit + 1,
        })
        const decoded = yield* storedData(decodeDelegationPayloads(rows.slice(0, limit).map(row => row.payload)))
        const items = boundedItems(decoded, WORKSPACE_STORE_READ_BYTE_CAPACITY, true)
        return { items, truncated: items.length < rows.length } satisfies DelegationList
      }),
    )

  const settleDelegation: WorkspaceStore['Service']['settleDelegation'] = (command: SettleDelegationCommand) =>
    guard(
      Effect.gen(function* () {
        yield* decodeSettleCommand(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const current = yield* loadDelegation(command.delegationId)
            if (!current) return yield* Effect.fail(safeError('not-found', 'Delegation was not found'))
            // Settlement is written once; a replayed terminal event returns the stored outcome.
            if (current.settledAt !== null) return current
            const wakeState =
              command.wakeState === undefined || current.wakeState === 'disposed'
                ? current.wakeState
                : command.wakeState
            const next: DelegationRecord = {
              ...current,
              status: command.status,
              resultText: command.resultText,
              resultTruncated: command.resultTruncated,
              pendingRequest: null,
              settledAt: command.occurredAt,
              wakeState,
            }
            yield* saveDelegation(next)
            // The wake commits with the settlement, so a crash between the two cannot lose it (ADR 0052).
            if (command.wakeState === 'pending' && wakeState === 'pending')
              yield* enqueueWake(next.id, command.occurredAt, command.occurredAt)
            return next
          }),
        )
      }),
    )

  const setDelegationWake: WorkspaceStore['Service']['setDelegationWake'] = (command: SetDelegationWakeCommand) =>
    guard(
      Effect.gen(function* () {
        yield* decodeWakeCommand(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const current = yield* loadDelegation(command.delegationId)
            if (!current) return yield* Effect.fail(safeError('not-found', 'Delegation was not found'))
            const next = { ...current, wakeState: command.wakeState, wake: command.wake ?? current.wake }
            yield* saveDelegation(next)
            return next
          }),
        )
      }),
    )

  const setDelegationPendingRequest: WorkspaceStore['Service']['setDelegationPendingRequest'] = (
    command: SetDelegationPendingRequestCommand,
  ) =>
    guard(
      Effect.gen(function* () {
        yield* decodePendingRequestCommand(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const current = yield* loadDelegation(command.delegationId)
            if (!current) return yield* Effect.fail(safeError('not-found', 'Delegation was not found'))
            if (current.settledAt !== null) return current
            // A failed decode stays unmapped, as before: guard reports it as database-unavailable.
            const run = yield* findRunStatus(current.childRunId)
            const runStatus = Option.isSome(run) ? run.value.status : null
            const status = delegationStatusFromRun({
              runStatus,
              cancelRequested: current.cancelRequestedAt !== null,
              pendingRequest: command.pendingRequest !== null,
            })
            const next = isSettledDelegationStatus(status)
              ? clearDelegationRequest(current)
              : { ...current, pendingRequest: command.pendingRequest, status }
            if (next !== current) yield* saveDelegation(next)
            return next
          }),
        )
      }),
    )

  const requestDelegationCancel: WorkspaceStore['Service']['requestDelegationCancel'] = (delegationId, requestedAt) =>
    guard(
      sql.withTransaction(
        Effect.gen(function* () {
          const current = yield* loadDelegation(delegationId)
          if (!current) return yield* Effect.fail(safeError('not-found', 'Delegation was not found'))
          if (current.settledAt !== null || current.cancelRequestedAt !== null) return current
          const next = { ...current, cancelRequestedAt: requestedAt }
          yield* saveDelegation(next)
          return next
        }),
      ),
    )

  const reopenDelegation: WorkspaceStore['Service']['reopenDelegation'] = (command: ReopenDelegationCommand) =>
    guard(
      Effect.gen(function* () {
        yield* decodeReopenCommand(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const current = yield* loadDelegation(command.delegationId)
            if (!current) return yield* Effect.fail(safeError('not-found', 'Delegation was not found'))
            if (current.childRunId === command.childRunId) return current
            if (current.settledAt === null)
              return yield* Effect.fail(safeError('invalid-transition', 'Delegation is still running'))
            // Check parent liveness in the same transaction that reopens the Delegation.
            const parent = yield* findParentRun(command.parentRunId)
            if (Option.isNone(parent) || parent.value.taskId !== current.parentTaskId)
              return yield* Effect.fail(safeError('not-found', 'Parent Run does not exist for this Task'))
            if (!ACTIVE_PARENT_STATUSES.includes(parent.value.status))
              return yield* Effect.fail(safeError('invalid-transition', 'Parent Run is not active'))
            const { wakeAttempts: _lostWakes, ...reopened } = current
            const next: DelegationRecord = {
              ...reopened,
              parentRunId: command.parentRunId,
              childRunId: command.childRunId,
              accessMode: command.accessMode,
              status: 'queued',
              wake: 'always',
              wakeState: 'notDue',
              pendingRequest: null,
              resultText: null,
              resultTruncated: false,
              cancelRequestedAt: null,
              resultReadAt: null,
              settledAt: null,
            }
            yield* sql`UPDATE workspace_delegation SET parent_run_id = ${next.parentRunId}, status = ${next.status}, wake_state = ${next.wakeState}, settled_at = NULL, payload = ${encode(next)} WHERE id = ${next.id}`
            return next
          }),
        )
      }),
    )

  const markDelegationRead: WorkspaceStore['Service']['markDelegationRead'] = (delegationId, readAt) =>
    guard(
      sql.withTransaction(
        Effect.gen(function* () {
          const current = yield* loadDelegation(delegationId)
          if (!current) return yield* Effect.fail(safeError('not-found', 'Delegation was not found'))
          if (current.settledAt === null || current.resultReadAt !== null) return current
          const next = { ...current, resultReadAt: readAt }
          yield* saveDelegation(next)
          return next
        }),
      ),
    )

  const listDueDelegationWakes: WorkspaceStore['Service']['listDueDelegationWakes'] = (limit, after) =>
    guard(
      Effect.gen(function* () {
        const rows = yield* storedData(
          findDueDelegationWakes({ afterCreatedAt: after?.createdAt ?? null, afterId: after?.id ?? null, limit }),
        )
        // Results are up to 16 Ki chars each, so the page is cut by size too; callers page until it is empty.
        return boundedItems(
          rows.map(row => row.payload),
          WORKSPACE_STORE_READ_BYTE_CAPACITY,
          true,
        )
      }),
    )

  return {
    enqueueWake,
    loadDelegation,
    saveDelegation,
    syncDelegationLiveState,
    createDelegation,
    getDelegation,
    getDelegationByChildTask,
    listDelegations,
    settleDelegation,
    setDelegationWake,
    setDelegationPendingRequest,
    requestDelegationCancel,
    reopenDelegation,
    markDelegationRead,
    listDueDelegationWakes,
  }
}

export type Delegations = ReturnType<typeof makeDelegations>
