import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import type { DispatchOwnership } from '@/infrastructure/sqlite/workspace/dispatch-ownership.js'
import { appendEvent } from '@/infrastructure/sqlite/workspace/execution-records.js'
import { decodeReadOptions, readPage } from '@/infrastructure/sqlite/workspace/read-paging.js'
import { fingerprint, type Receipts, validateCommandBytes } from '@/infrastructure/sqlite/workspace/receipts.js'
import {
  decodeJson,
  encode,
  safeError,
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

export function makeRuntimeIntents(
  ctx: WorkspaceStoreContext,
  deps: Pick<Receipts, 'replayReceipt' | 'saveReceipt'> & Pick<DispatchOwnership, 'loadOwnedDispatch'>,
) {
  const { sql, guard } = ctx
  const { replayReceipt, saveReceipt, loadOwnedDispatch } = deps

  const recordRequestResponse: WorkspaceStore['Service']['recordRequestResponse'] = command =>
    guard(
      Effect.gen(function* () {
        yield* Schema.decodeUnknownEffect(recordRequestResponseCommandSchema)(command).pipe(
          Effect.mapError(() => safeError('invalid-data', 'Request response command is invalid')),
        )
        yield* validateCommandBytes(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const replay = yield* replayReceipt('recordRequestResponse', command)
            if (replay) return replay
            const { run } = yield* loadOwnedDispatch(command.runId, command.ownerEpoch, true)
            const pending =
              yield* sql`SELECT state FROM workspace_driver_request_state WHERE run_id = ${command.runId} AND request_id = ${command.requestId}`
            const prior =
              yield* sql`SELECT state FROM workspace_request_response_intent WHERE run_id = ${command.runId} AND request_id = ${command.requestId}`
            if (run.generation !== command.generation || pending[0]?.state !== 'pending' || prior.length > 0)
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
        yield* Schema.decodeUnknownEffect(settleDeliveryCommandSchema)(outcome).pipe(
          Effect.mapError(() => safeError('invalid-data', 'Delivery outcome is invalid')),
        )
        yield* validateCommandBytes(outcome)
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const { run } = yield* loadOwnedDispatch(runId, outcome.ownerEpoch, true)
            const rows =
              yield* sql`SELECT payload FROM workspace_request_response_intent WHERE run_id = ${runId} AND request_id = ${requestId}`
            if (!rows[0]) return yield* Effect.fail(safeError('not-found', 'Request response intent does not exist'))
            const intent = yield* decodeJson(requestResponseIntentSchema)(String(rows[0].payload))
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
        yield* Schema.decodeUnknownEffect(recordSteerCommandSchema)(command).pipe(
          Effect.mapError(() => safeError('invalid-data', 'Steering command is invalid')),
        )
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
        yield* Schema.decodeUnknownEffect(settleDeliveryCommandSchema)(outcome).pipe(
          Effect.mapError(() => safeError('invalid-data', 'Delivery outcome is invalid')),
        )
        yield* validateCommandBytes(outcome)
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const { run } = yield* loadOwnedDispatch(runId, outcome.ownerEpoch)
            const rows =
              yield* sql`SELECT payload FROM workspace_steer_intent WHERE run_id = ${runId} AND command_id = ${commandId}`
            if (!rows[0]) return yield* Effect.fail(safeError('not-found', 'Steering intent does not exist'))
            const intent = yield* decodeJson(steerIntentSchema)(String(rows[0].payload))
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
            const counts =
              yield* sql`SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN i.rowid > ${afterPosition} THEN 1 ELSE 0 END), 0) AS remaining FROM workspace_request_response_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE r.task_id = ${taskId}`
            const rows =
              yield* sql`SELECT i.rowid AS position, i.payload FROM workspace_request_response_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE r.task_id = ${taskId} AND i.rowid > ${afterPosition} ORDER BY i.rowid LIMIT ${limit}`
            const items = yield* Effect.forEach(rows, row =>
              Effect.gen(function* () {
                const intent = yield* decodeJson(requestResponseIntentSchema)(String(row.payload))
                return yield* Schema.decodeUnknownEffect(requestResponseHistoryItemSchema)({
                  ...intent,
                  position: Number(row.position),
                }).pipe(Effect.mapError(() => safeError('invalid-data', 'Stored response cursor failed validation')))
              }),
            )
            return readPage(items, Number(counts[0]?.total ?? 0), Number(counts[0]?.remaining ?? 0))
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
            const counts =
              yield* sql`SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN i.rowid > ${afterPosition} THEN 1 ELSE 0 END), 0) AS remaining FROM workspace_steer_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE r.task_id = ${taskId}`
            const rows =
              yield* sql`SELECT i.rowid AS position, i.payload FROM workspace_steer_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE r.task_id = ${taskId} AND i.rowid > ${afterPosition} ORDER BY i.rowid LIMIT ${limit}`
            const items = yield* Effect.forEach(rows, row =>
              Effect.gen(function* () {
                const intent = yield* decodeJson(steerIntentSchema)(String(row.payload))
                return yield* Schema.decodeUnknownEffect(steerHistoryItemSchema)({
                  ...intent,
                  position: Number(row.position),
                }).pipe(Effect.mapError(() => safeError('invalid-data', 'Stored steering cursor failed validation')))
              }),
            )
            return readPage(items, Number(counts[0]?.total ?? 0), Number(counts[0]?.remaining ?? 0))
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
