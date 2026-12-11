import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import type { DispatchOwnership } from '@/infrastructure/sqlite/workspace/dispatch-ownership.js'
import { appendEvent } from '@/infrastructure/sqlite/workspace/execution-records.js'
import { decodeReadOptions, readPage } from '@/infrastructure/sqlite/workspace/read-paging.js'
import { fingerprint, type Receipts, validateCommandBytes } from '@/infrastructure/sqlite/workspace/receipts.js'
import {
  decodeInput,
  encode,
  payloadColumn,
  safeError,
  storedData,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import {
  recordRequestResponseCommandSchema,
  recordSteerCommandSchema,
  requestResponseHistoryItemSchema,
  requestResponseIntentSchema,
  type SettleDeliveryCommand,
  settleDeliveryCommandSchema,
  steerHistoryItemSchema,
  steerIntentSchema,
  type WorkspaceDeliveryOutcome,
} from '@/shared/schemas/workspace-store.js'

function deliveryOutcome(command: SettleDeliveryCommand): WorkspaceDeliveryOutcome {
  return {
    outcome: command.outcome,
    ...(command.nativeConfirmation === undefined ? {} : { nativeConfirmation: command.nativeConfirmation }),
    ...(command.nativeRequestId === undefined ? {} : { nativeRequestId: command.nativeRequestId }),
  }
}

// Row schemas of this module's queries. Columns are aliased to camelCase in SQL so a row decodes straight into them.
const stateRow = Schema.Struct({ state: Schema.String })
const pageCountsRow = Schema.Struct({ total: Schema.Number, remaining: Schema.Number })
const requestResponseRow = Schema.Struct({
  position: Schema.Number,
  ...payloadColumn(requestResponseIntentSchema).fields,
})
const steerRow = Schema.Struct({ position: Schema.Number, ...payloadColumn(steerIntentSchema).fields })
const requestKey = Schema.Struct({ runId: Schema.String, requestId: Schema.String })
const steerKey = Schema.Struct({ runId: Schema.String, commandId: Schema.String })
const pageRequest = Schema.Struct({ taskId: Schema.String, afterPosition: Schema.Number, limit: Schema.Number })

const decodeRecordRequestResponse = decodeInput(
  recordRequestResponseCommandSchema,
  'Request response command is invalid',
)
const decodeRecordSteer = decodeInput(recordSteerCommandSchema, 'Steering command is invalid')
const decodeDeliveryOutcome = decodeInput(settleDeliveryCommandSchema, 'Delivery outcome is invalid')
const decodeResponseHistoryItem = decodeInput(
  requestResponseHistoryItemSchema,
  'Stored response cursor failed validation',
)
const decodeSteerHistoryItem = decodeInput(steerHistoryItemSchema, 'Stored steering cursor failed validation')

const noPageCounts = { total: 0, remaining: 0 }

export function makeRuntimeIntents(
  ctx: WorkspaceStoreContext,
  deps: Pick<Receipts, 'replayReceipt' | 'saveReceipt'> & Pick<DispatchOwnership, 'loadOwnedDispatch'>,
) {
  const { sql, guard } = ctx
  const { replayReceipt, saveReceipt, loadOwnedDispatch } = deps

  const findPendingRequestState = SqlSchema.findOneOption({
    Request: requestKey,
    Result: stateRow,
    execute: ({ runId, requestId }) =>
      sql`SELECT state FROM workspace_driver_request_state WHERE run_id = ${runId} AND request_id = ${requestId}`,
  })

  const findResponseIntentState = SqlSchema.findOneOption({
    Request: requestKey,
    Result: stateRow,
    execute: ({ runId, requestId }) =>
      sql`SELECT state FROM workspace_request_response_intent WHERE run_id = ${runId} AND request_id = ${requestId}`,
  })

  const findResponseIntent = SqlSchema.findOneOption({
    Request: requestKey,
    Result: payloadColumn(requestResponseIntentSchema),
    execute: ({ runId, requestId }) =>
      sql`SELECT payload FROM workspace_request_response_intent WHERE run_id = ${runId} AND request_id = ${requestId}`,
  })

  const findSteerIntent = SqlSchema.findOneOption({
    Request: steerKey,
    Result: payloadColumn(steerIntentSchema),
    execute: ({ runId, commandId }) =>
      sql`SELECT payload FROM workspace_steer_intent WHERE run_id = ${runId} AND command_id = ${commandId}`,
  })

  const findResponsePageCounts = SqlSchema.findOneOption({
    Request: pageRequest,
    Result: pageCountsRow,
    execute: ({ taskId, afterPosition }) =>
      sql`SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN i.rowid > ${afterPosition} THEN 1 ELSE 0 END), 0) AS remaining FROM workspace_request_response_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE r.task_id = ${taskId}`,
  })

  const findResponsePage = SqlSchema.findAll({
    Request: pageRequest,
    Result: requestResponseRow,
    execute: ({ taskId, afterPosition, limit }) =>
      sql`SELECT i.rowid AS position, i.payload FROM workspace_request_response_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE r.task_id = ${taskId} AND i.rowid > ${afterPosition} ORDER BY i.rowid LIMIT ${limit}`,
  })

  const findSteerPageCounts = SqlSchema.findOneOption({
    Request: pageRequest,
    Result: pageCountsRow,
    execute: ({ taskId, afterPosition }) =>
      sql`SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN i.rowid > ${afterPosition} THEN 1 ELSE 0 END), 0) AS remaining FROM workspace_steer_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE r.task_id = ${taskId}`,
  })

  const findSteerPage = SqlSchema.findAll({
    Request: pageRequest,
    Result: steerRow,
    execute: ({ taskId, afterPosition, limit }) =>
      sql`SELECT i.rowid AS position, i.payload FROM workspace_steer_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE r.task_id = ${taskId} AND i.rowid > ${afterPosition} ORDER BY i.rowid LIMIT ${limit}`,
  })

  const recordRequestResponse: WorkspaceStore['Service']['recordRequestResponse'] = command =>
    guard(
      Effect.gen(function* () {
        yield* decodeRecordRequestResponse(command)
        yield* validateCommandBytes(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const replay = yield* replayReceipt('recordRequestResponse', command)
            if (replay) return replay
            const { run } = yield* loadOwnedDispatch(command.runId, command.ownerEpoch, true)
            const key = { runId: command.runId, requestId: command.requestId }
            const pending = yield* findPendingRequestState(key)
            const prior = yield* findResponseIntentState(key)
            if (
              run.generation !== command.generation ||
              Option.getOrUndefined(pending)?.state !== 'pending' ||
              Option.isSome(prior)
            )
              return yield* Effect.fail(safeError('stale-request', 'Request is no longer available for a response'))
            const intent = { ...command, state: 'pending' as const }
            yield* sql`INSERT INTO workspace_request_response_intent (run_id, request_id, state, payload) VALUES (${command.runId}, ${command.requestId}, 'pending', ${encode(intent)})`
            yield* appendEvent(run, 'requestResponseRecorded', command.issuedAt, {
              commandId: command.commandId,
              requestId: command.requestId,
            })
            return yield* saveReceipt('recordRequestResponse', command)
          }),
        )
      }),
    )

  const settleRequestResponse: WorkspaceStore['Service']['settleRequestResponse'] = (runId, requestId, outcome) =>
    guard(
      Effect.gen(function* () {
        yield* decodeDeliveryOutcome(outcome)
        yield* validateCommandBytes(outcome)
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const { run } = yield* loadOwnedDispatch(runId, outcome.ownerEpoch, true)
            const stored = yield* findResponseIntent({ runId, requestId }).pipe(storedData)
            if (Option.isNone(stored))
              return yield* Effect.fail(safeError('not-found', 'Request response intent does not exist'))
            const intent = stored.value.payload
            const delivery = deliveryOutcome(outcome)
            if (intent.delivery) {
              if (fingerprint(intent.delivery) === fingerprint(delivery)) return
              return yield* Effect.fail(safeError('invalid-transition', 'Delivery was already settled'))
            }
            const state = intent.state === 'resolved' ? 'resolved' : outcome.outcome
            yield* sql`UPDATE workspace_request_response_intent SET state = ${state}, payload = ${encode({ ...intent, state, delivery })} WHERE run_id = ${runId} AND request_id = ${requestId}`
            yield* appendEvent(run, 'requestResponseSettled', outcome.occurredAt, { requestId, ...delivery })
          }),
        )
      }),
    )

  const recordSteer: WorkspaceStore['Service']['recordSteer'] = command =>
    guard(
      Effect.gen(function* () {
        yield* decodeRecordSteer(command)
        yield* validateCommandBytes(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const replay = yield* replayReceipt('recordSteer', command)
            if (replay) return replay
            const { run } = yield* loadOwnedDispatch(command.runId, command.ownerEpoch)
            if (run.status === 'completed' || run.status === 'failed' || run.status === 'interrupted')
              return yield* Effect.fail(safeError('invalid-transition', 'Terminal Run cannot accept steering'))
            if (
              command.generation !== run.generation ||
              (command.expectedNativeTurnId !== undefined && command.expectedNativeTurnId !== run.nativeTurnId)
            )
              return yield* Effect.fail(
                safeError('membership-conflict', 'Steering does not match the current generation or native turn'),
              )
            yield* sql`INSERT INTO workspace_steer_intent (command_id, run_id, state, payload) VALUES (${command.commandId}, ${command.runId}, 'pending', ${encode({ ...command, state: 'pending' })})`
            yield* appendEvent(run, 'steerRecorded', command.issuedAt, {
              commandId: command.commandId,
              // A chat message delivered mid-turn keeps its sender and text, so the timeline shows it where it arrived.
              ...(command.chatSender ? { chatSender: command.chatSender, message: command.message } : {}),
            })
            return yield* saveReceipt('recordSteer', command)
          }),
        )
      }),
    )

  const settleSteer: WorkspaceStore['Service']['settleSteer'] = (runId, commandId, outcome) =>
    guard(
      Effect.gen(function* () {
        yield* decodeDeliveryOutcome(outcome)
        yield* validateCommandBytes(outcome)
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const { run } = yield* loadOwnedDispatch(runId, outcome.ownerEpoch)
            const stored = yield* findSteerIntent({ runId, commandId }).pipe(storedData)
            if (Option.isNone(stored))
              return yield* Effect.fail(safeError('not-found', 'Steering intent does not exist'))
            const intent = stored.value.payload
            const delivery = deliveryOutcome(outcome)
            if (intent.delivery) {
              if (fingerprint(intent.delivery) === fingerprint(delivery)) return
              return yield* Effect.fail(safeError('invalid-transition', 'Delivery was already settled'))
            }
            yield* sql`UPDATE workspace_steer_intent SET state = ${outcome.outcome}, payload = ${encode({ ...intent, state: outcome.outcome, delivery })} WHERE run_id = ${runId} AND command_id = ${commandId}`
            yield* appendEvent(run, 'steerSettled', outcome.occurredAt, { commandId, ...delivery })
          }),
        )
      }),
    )

  const listRequestResponses: WorkspaceStore['Service']['listRequestResponses'] = (taskId, options) =>
    guard(
      Effect.gen(function* () {
        const { afterPosition, limit } = yield* decodeReadOptions(options)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const page = { taskId, afterPosition, limit }
            const counts = Option.getOrElse(yield* findResponsePageCounts(page), () => noPageCounts)
            const rows = yield* findResponsePage(page).pipe(storedData)
            const items = yield* Effect.forEach(rows, ({ position, payload }) =>
              decodeResponseHistoryItem({ ...payload, position }),
            )
            return readPage(items, counts.total, counts.remaining)
          }),
        )
      }),
    )

  const listSteerIntents: WorkspaceStore['Service']['listSteerIntents'] = (taskId, options) =>
    guard(
      Effect.gen(function* () {
        const { afterPosition, limit } = yield* decodeReadOptions(options)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const page = { taskId, afterPosition, limit }
            const counts = Option.getOrElse(yield* findSteerPageCounts(page), () => noPageCounts)
            const rows = yield* findSteerPage(page).pipe(storedData)
            const items = yield* Effect.forEach(rows, ({ position, payload }) =>
              decodeSteerHistoryItem({ ...payload, position }),
            )
            return readPage(items, counts.total, counts.remaining)
          }),
        )
      }),
    )

  return {
    recordRequestResponse,
    settleRequestResponse,
    recordSteer,
    settleSteer,
    listRequestResponses,
    listSteerIntents,
  }
}

export type RuntimeIntents = ReturnType<typeof makeRuntimeIntents>
