import { SCRATCH_ROOT_CHECKOUT_ID } from '@watchtower/core/domain/workspace/scratch-ids'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import {
  beginRunCommandSchema,
  enqueueFollowUpCommandSchema,
  followUpReceiptSchema,
  promotedFollowUpSchema,
  queuedFollowUpHeadSchema,
} from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import type { Delegations } from './delegations.js'
import type { Dispatch } from './dispatch.js'
import { decodeWorkerEpoch, storedConfigValues } from './execution-records.js'
import { type FollowUpRows, queuedFollowUpRow } from './follow-up-rows.js'
import { decodeReadOptions, readPage } from './read-paging.js'
import { matchesReceipt, receiptFingerprint, type Receipts, validateCommandBytes } from './receipts.js'
import { decodeInput, decodeJson, encode, safeError, storedData, type WorkspaceStoreContext } from './store-support.js'

const decodeEnqueueFollowUp = decodeInput(enqueueFollowUpCommandSchema, 'Follow-up command is invalid')
const decodePromotionCommand = decodeInput(beginRunCommandSchema, 'Promotion Run command is invalid')
// Context columns are plain text until the head schema narrows them.
const decodeFollowUpHead = decodeInput(queuedFollowUpHeadSchema, 'Stored follow-up head context failed validation')

const membershipRow = Schema.Struct({ taskId: Schema.String, archived: Schema.BooleanFromBit })
const heldRow = Schema.Struct({ held: Schema.BooleanFromBit })
const queueCountsRow = Schema.Struct({ total: Schema.Number, remaining: Schema.Number })
const workerEpochRow = Schema.Struct({ retiredEpoch: Schema.Number, allocatedEpoch: Schema.Number })
const followUpHeadRow = Schema.Struct({
  ...queuedFollowUpRow.fields,
  projectId: Schema.String,
  checkoutId: Schema.NullOr(Schema.String),
  driverId: Schema.NullOr(Schema.String),
  connectionId: Schema.NullOr(Schema.String),
  modelId: Schema.NullOr(Schema.String),
  modeId: Schema.NullOr(Schema.String),
  configValues: Schema.NullOr(Schema.String),
  generation: Schema.NullOr(Schema.Number),
  runStatus: Schema.NullOr(Schema.String),
  nativeSessionId: Schema.NullOr(Schema.String),
  sessionStatus: Schema.NullOr(Schema.String),
})
const queueHeadRow = Schema.Struct({
  position: Schema.Number,
  payload: Schema.fromJsonString(enqueueFollowUpCommandSchema),
})
const pageRequest = Schema.Struct({ conversationId: Schema.String, afterPosition: Schema.Number, limit: Schema.Number })
const headPageRequest = Schema.Struct({ afterPosition: Schema.Number, limit: Schema.Number })

export function makeFollowUps(
  ctx: WorkspaceStoreContext,
  deps: Pick<Receipts, 'lookupReceipt'> &
    Pick<FollowUpRows, 'queuedFollowUpFromRow' | 'readScratchBinding'> &
    Pick<Dispatch, 'beginRun'> &
    Pick<Delegations, 'continueDelegation'>,
) {
  const { sql, guard } = ctx
  const { lookupReceipt, queuedFollowUpFromRow, readScratchBinding, beginRun, continueDelegation } = deps

  const findMembership = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: membershipRow,
    execute: conversationId =>
      sql`SELECT c.task_id AS "taskId", t.archived FROM workspace_conversation c JOIN workspace_task t ON t.id = c.task_id WHERE c.id = ${conversationId}`,
  })

  const findQueueHeadHeld = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: heldRow,
    execute: conversationId =>
      sql`SELECT held FROM workspace_follow_up_queue WHERE conversation_id = ${conversationId} ORDER BY position LIMIT 1`,
  })

  const countQueuedFollowUps = SqlSchema.findOne({
    Request: Schema.Struct({ conversationId: Schema.String, afterPosition: Schema.Number }),
    Result: queueCountsRow,
    execute: ({ conversationId, afterPosition }) =>
      sql`SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN position > ${afterPosition} THEN 1 ELSE 0 END), 0) AS remaining FROM workspace_follow_up_queue WHERE conversation_id = ${conversationId}`,
  })

  const findQueuedFollowUps = SqlSchema.findAll({
    Request: pageRequest,
    Result: queuedFollowUpRow,
    execute: ({ conversationId, afterPosition, limit }) =>
      sql`SELECT position, payload, held FROM workspace_follow_up_queue WHERE conversation_id = ${conversationId} AND position > ${afterPosition} ORDER BY position LIMIT ${limit}`,
  })

  const countQueuedFollowUpHeads = SqlSchema.findOne({
    Request: Schema.Number,
    Result: queueCountsRow,
    execute: afterPosition => sql`
      SELECT COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN head.position > ${afterPosition} THEN 1 ELSE 0 END), 0) AS remaining
      FROM workspace_follow_up_queue head
      WHERE head.position = (
        SELECT MIN(candidate.position) FROM workspace_follow_up_queue candidate
        WHERE candidate.conversation_id = head.conversation_id
      )
    `,
  })

  const findQueuedFollowUpHeads = SqlSchema.findAll({
    Request: headPageRequest,
    Result: followUpHeadRow,
    execute: ({ afterPosition, limit }) => sql`
      SELECT head.position, head.payload, head.held,
        task.project_id AS "projectId", intent.checkout_id AS "checkoutId", intent.driver_id AS "driverId",
        intent.connection_id AS "connectionId", intent.model_id AS "modelId", intent.mode_id AS "modeId",
        intent.config_values AS "configValues", run.generation, run.status AS "runStatus",
        session.native_session_id AS "nativeSessionId", session.status AS "sessionStatus"
      FROM workspace_follow_up_queue head
      JOIN workspace_conversation conversation ON conversation.id = head.conversation_id
      JOIN workspace_task task ON task.id = conversation.task_id
      LEFT JOIN workspace_dispatch_intent intent ON intent.run_id = (
        SELECT latest.run_id
        FROM workspace_dispatch_intent latest
        JOIN workspace_agent_run latest_run ON latest_run.id = latest.run_id
        WHERE latest.conversation_id = head.conversation_id
        ORDER BY latest_run.rowid DESC LIMIT 1
      )
      LEFT JOIN workspace_agent_run run ON run.id = intent.run_id
      -- A Run whose launch failed was never bound, so the session it asked to resume is still the chat's own.
      LEFT JOIN workspace_agent_session session ON session.id = COALESCE(run.session_id, (
        SELECT requested.id FROM workspace_agent_session requested
        WHERE requested.driver_id = intent.driver_id AND requested.connection_id = intent.connection_id
          AND requested.native_session_id = intent.requested_native_session_id
          AND requested.conversation_id = head.conversation_id
      ))
      WHERE head.position > ${afterPosition}
        AND head.position = (
          SELECT MIN(candidate.position) FROM workspace_follow_up_queue candidate
          WHERE candidate.conversation_id = head.conversation_id
        )
      ORDER BY head.position LIMIT ${limit}
    `,
  })

  const findWorkerEpoch = SqlSchema.findOneOption({
    Request: Schema.Void,
    Result: workerEpochRow,
    execute: () =>
      sql`SELECT retired_epoch AS "retiredEpoch", allocated_epoch AS "allocatedEpoch" FROM workspace_worker_epoch WHERE singleton = 1`,
  })

  const findQueueHead = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: queueHeadRow,
    execute: conversationId =>
      sql`SELECT position, payload FROM workspace_follow_up_queue WHERE conversation_id = ${conversationId} ORDER BY position LIMIT 1`,
  })

  const enqueueFollowUp: WorkspaceStore['Service']['enqueueFollowUp'] = command =>
    guard(
      Effect.gen(function* () {
        yield* decodeEnqueueFollowUp(command)
        yield* validateCommandBytes(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { key: commandKey, prior } = yield* lookupReceipt(command.commandId)
            if (prior[0]) {
              if (!matchesReceipt(prior[0].fingerprint, 'enqueueFollowUp', command))
                return yield* Effect.fail(
                  safeError('command-conflict', 'Command ID was already used with different input'),
                )
              const receipt = yield* decodeJson(followUpReceiptSchema)(prior[0].payload)
              return { ...receipt, replayed: true }
            }
            const membership = yield* findMembership(command.conversationId)
            if (Option.isNone(membership))
              return yield* Effect.fail(safeError('not-found', 'Conversation does not exist'))
            if (membership.value.taskId !== command.taskId || membership.value.archived)
              return yield* Effect.fail(
                safeError('membership-conflict', 'Follow-up must belong to an active Task and Conversation'),
              )
            const priorQueue = yield* findQueueHeadHeld(command.conversationId)
            const held = Option.isSome(priorQueue) && priorQueue.value.held
            yield* sql`INSERT INTO workspace_follow_up_queue (command_id, task_id, conversation_id, payload, held) VALUES (${command.commandId}, ${command.taskId}, ${command.conversationId}, ${encode(command)}, ${held ? 1 : 0})`
            const receipt = {
              commandId: command.commandId,
              conversationId: command.conversationId,
              acceptedAt: command.issuedAt,
              replayed: false,
            }
            yield* sql`INSERT INTO workspace_command_receipt (command_id, fingerprint, payload) VALUES (${commandKey}, ${receiptFingerprint('enqueueFollowUp', command)}, ${encode(receipt)})`
            return receipt
          }),
        )
      }),
    )

  const listQueuedFollowUps: WorkspaceStore['Service']['listQueuedFollowUps'] = (conversationId, options) =>
    guard(
      Effect.gen(function* () {
        const { afterPosition, limit } = yield* decodeReadOptions(options)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const counts = yield* countQueuedFollowUps({ conversationId, afterPosition })
            const rows = yield* storedData(findQueuedFollowUps({ conversationId, afterPosition, limit }))
            const items = yield* Effect.forEach(rows, queuedFollowUpFromRow)
            return readPage(items, counts.total, counts.remaining)
          }),
        )
      }),
    )

  const listQueuedFollowUpHeads: WorkspaceStore['Service']['listQueuedFollowUpHeads'] = options =>
    guard(
      Effect.gen(function* () {
        const { afterPosition, limit } = yield* decodeReadOptions(options)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const counts = yield* countQueuedFollowUpHeads(afterPosition)
            const rows = yield* storedData(findQueuedFollowUpHeads({ afterPosition, limit }))
            const items = yield* Effect.forEach(rows, row =>
              Effect.gen(function* () {
                const queued = yield* queuedFollowUpFromRow(row)
                const context = row.runStatus
                  ? {
                      projectId: row.projectId,
                      checkoutId: String(row.checkoutId),
                      driverId: String(row.driverId),
                      connectionId: String(row.connectionId),
                      modelId: row.modelId,
                      modeId: row.modeId,
                      ...(yield* storedConfigValues(row.configValues)),
                      generation: Number(row.generation),
                      nativeSessionId: row.nativeSessionId,
                      sessionStatus: row.sessionStatus,
                      runStatus: row.runStatus,
                    }
                  : null
                return yield* decodeFollowUpHead({ ...queued, context })
              }),
            )
            return readPage(items, counts.total, counts.remaining)
          }),
        )
      }),
    )

  const holdQueuedFollowUps: WorkspaceStore['Service']['holdQueuedFollowUps'] = (conversationId, ownerEpoch) =>
    guard(
      Effect.gen(function* () {
        yield* decodeWorkerEpoch(ownerEpoch)
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const worker = yield* findWorkerEpoch(undefined)
            const { retiredEpoch, allocatedEpoch } = Option.getOrElse(worker, () => ({
              retiredEpoch: 0,
              allocatedEpoch: 0,
            }))
            if (ownerEpoch <= retiredEpoch || (allocatedEpoch > 0 && ownerEpoch !== allocatedEpoch))
              return yield* Effect.fail(safeError('stale-epoch', 'Queue hold owner epoch is stale'))
            yield* sql`UPDATE workspace_follow_up_queue SET held = 1 WHERE conversation_id = ${conversationId}`
          }),
        )
      }),
    )

  const cancelQueuedFollowUp: WorkspaceStore['Service']['cancelQueuedFollowUp'] = (conversationId, commandId) =>
    guard(
      sql`DELETE FROM workspace_follow_up_queue WHERE conversation_id = ${conversationId} AND command_id = ${commandId}`.pipe(
        Effect.asVoid,
      ),
    )

  // Beginning the Run in the dequeue transaction prevents loss or double promotion after a crash.
  const promoteNextFollowUp: WorkspaceStore['Service']['promoteNextFollowUp'] = (conversationId, command) =>
    guard(
      Effect.gen(function* () {
        yield* decodePromotionCommand(command)
        if (command.conversationId !== conversationId)
          return yield* Effect.fail(safeError('membership-conflict', 'Promotion Conversation does not match the Run'))
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { key: commandKey, prior } = yield* lookupReceipt(command.commandId)
            if (prior[0]) {
              if (
                !matchesReceipt(prior[0].fingerprint, 'promoteFollowUp', command) ||
                prior[0].promotionPayload == null
              )
                return yield* Effect.fail(
                  safeError('command-conflict', 'Command ID was already used with different input'),
                )
              const promoted = yield* decodeJson(promotedFollowUpSchema)(prior[0].promotionPayload)
              return { ...promoted, receipt: { ...promoted.receipt, replayed: true } }
            }
            const active =
              yield* sql`SELECT r.id FROM workspace_agent_run r JOIN workspace_dispatch_intent i ON i.run_id = r.id WHERE i.conversation_id = ${conversationId} AND r.status NOT IN ('completed', 'failed', 'interrupted') AND i.state NOT IN ('settled', 'failed') LIMIT 1`
            if (active.length > 0) return null
            yield* sql`UPDATE workspace_follow_up_queue SET held = 0 WHERE conversation_id = ${conversationId}`
            const head = yield* storedData(findQueueHead(conversationId))
            if (Option.isNone(head)) return null
            const followUpCommand = head.value.payload
            if (followUpCommand.taskId !== command.taskId)
              return yield* Effect.fail(
                safeError('membership-conflict', 'Promotion Task does not match queued follow-up'),
              )
            const requestedCheckoutId = followUpCommand.checkoutId ?? command.checkoutId
            const checkoutId =
              requestedCheckoutId === SCRATCH_ROOT_CHECKOUT_ID
                ? ((yield* readScratchBinding(conversationId)) ?? requestedCheckoutId)
                : requestedCheckoutId
            const followUp = {
              ...followUpCommand,
              ...(followUpCommand.checkoutId === SCRATCH_ROOT_CHECKOUT_ID ? { checkoutId } : {}),
              position: head.value.position,
            }
            const receipt = yield* beginRun({
              ...command,
              checkoutId,
              generation: followUp.generation ?? command.generation,
              prompt: followUp.prompt,
              attachments: followUp.attachments ?? [],
              driverId: followUp.driverId ?? command.driverId,
              connectionId: followUp.connectionId ?? command.connectionId,
              modelId: followUp.modelId === undefined ? command.modelId : followUp.modelId,
              modeId: followUp.modeId === undefined ? command.modeId : followUp.modeId,
              configValues: followUp.configValues ?? command.configValues,
              accessMode: followUp.accessMode === undefined ? command.accessMode : followUp.accessMode,
              nativeSessionId: followUp.nativeSessionId ?? command.nativeSessionId,
              ...(followUp.origin === 'delegation'
                ? { origin: 'delegation' as const, delegationId: followUp.delegationId }
                : {}),
              ...(followUp.origin === 'chat' && followUp.chatSender
                ? { origin: 'chat' as const, chatSender: followUp.chatSender }
                : {}),
              ...(followUp.origin === 'director' && followUp.director
                ? { origin: 'director' as const, director: followUp.director }
                : {}),
            })
            if (receipt.replayed)
              return yield* Effect.fail(safeError('command-conflict', 'Promotion requires a new Run command'))
            // A parent's message to its running Delegated Task continues the Delegation in the Run that carries it.
            const delegation = followUp.origin === 'chat' ? followUp.chatSender?.delegation : undefined
            if (delegation?.from === 'parent') yield* continueDelegation(delegation.id, conversationId, receipt.runId)
            const promoted = { followUp, receipt }
            yield* sql`UPDATE workspace_command_receipt SET fingerprint = ${receiptFingerprint('promoteFollowUp', command)}, promotion_payload = ${encode(promoted)} WHERE command_id = ${commandKey}`
            yield* sql`DELETE FROM workspace_follow_up_queue WHERE position = ${followUp.position}`
            return promoted
          }),
        )
      }),
    )

  return {
    enqueueFollowUp,
    listQueuedFollowUps,
    listQueuedFollowUpHeads,
    holdQueuedFollowUps,
    cancelQueuedFollowUp,
    promoteNextFollowUp,
  }
}

export type FollowUps = ReturnType<typeof makeFollowUps>
