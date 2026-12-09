import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import { SCRATCH_ROOT_CHECKOUT_ID } from '@/core/domain/workspace/scratch-ids.js'
import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import type { Dispatch } from '@/infrastructure/sqlite/workspace/dispatch.js'
import { decodeWorkerEpoch } from '@/infrastructure/sqlite/workspace/execution-records.js'
import type { FollowUpRows } from '@/infrastructure/sqlite/workspace/follow-up-rows.js'
import { decodeReadOptions, readPage } from '@/infrastructure/sqlite/workspace/read-paging.js'
import {
  matchesReceipt,
  receiptFingerprint,
  type Receipts,
  validateCommandBytes,
} from '@/infrastructure/sqlite/workspace/receipts.js'
import {
  decodeJson,
  encode,
  safeError,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import {
  beginRunCommandSchema,
  enqueueFollowUpCommandSchema,
  followUpReceiptSchema,
  promotedFollowUpSchema,
  queuedFollowUpHeadSchema,
} from '@/shared/schemas/workspace-store.js'

export function makeFollowUps(
  ctx: WorkspaceStoreContext,
  deps: Pick<Receipts, 'lookupReceipt'> &
    Pick<FollowUpRows, 'decodeQueuedFollowUp' | 'readScratchBinding'> &
    Pick<Dispatch, 'beginRun'>,
) {
  const { sql, guard } = ctx
  const { lookupReceipt, decodeQueuedFollowUp, readScratchBinding, beginRun } = deps

  const enqueueFollowUp: WorkspaceStore['Service']['enqueueFollowUp'] = command =>
    guard(
      Effect.gen(function* () {
        yield* Schema.decodeUnknownEffect(enqueueFollowUpCommandSchema)(command).pipe(
          Effect.mapError(() => safeError('invalid-data', 'Follow-up command is invalid')),
        )
        yield* validateCommandBytes(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { key: commandKey, prior } = yield* lookupReceipt(command.commandId)
            if (prior[0]) {
              if (!matchesReceipt(String(prior[0].fingerprint), 'enqueueFollowUp', command))
                return yield* Effect.fail(
                  safeError('command-conflict', 'Command ID was already used with different input'),
                )
              const receipt = yield* decodeJson(followUpReceiptSchema)(String(prior[0].payload))
              return { ...receipt, replayed: true }
            }
            const membership =
              yield* sql`SELECT c.task_id, t.archived FROM workspace_conversation c JOIN workspace_task t ON t.id = c.task_id WHERE c.id = ${command.conversationId}`
            if (!membership[0]) return yield* Effect.fail(safeError('not-found', 'Conversation does not exist'))
            if (membership[0].task_id !== command.taskId || membership[0].archived)
              return yield* Effect.fail(
                safeError('membership-conflict', 'Follow-up must belong to an active Task and Conversation'),
              )
            const priorQueue =
              yield* sql`SELECT held FROM workspace_follow_up_queue WHERE conversation_id = ${command.conversationId} ORDER BY position LIMIT 1`
            const held = Number(priorQueue[0]?.held ?? 0) === 1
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
            const counts =
              yield* sql`SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN position > ${afterPosition} THEN 1 ELSE 0 END), 0) AS remaining FROM workspace_follow_up_queue WHERE conversation_id = ${conversationId}`
            const rows =
              yield* sql`SELECT position, payload, held FROM workspace_follow_up_queue WHERE conversation_id = ${conversationId} AND position > ${afterPosition} ORDER BY position LIMIT ${limit}`
            const items = yield* Effect.forEach(rows, decodeQueuedFollowUp)
            return readPage(items, Number(counts[0]?.total ?? 0), Number(counts[0]?.remaining ?? 0))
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
            const counts = yield* sql`
              SELECT COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN head.position > ${afterPosition} THEN 1 ELSE 0 END), 0) AS remaining
              FROM workspace_follow_up_queue head
              WHERE head.position = (
                SELECT MIN(candidate.position) FROM workspace_follow_up_queue candidate
                WHERE candidate.conversation_id = head.conversation_id
              )
            `
            const rows = yield* sql`
              SELECT head.position, head.payload, head.held,
                task.project_id, intent.checkout_id, intent.driver_id, intent.connection_id,
                run.generation, run.status AS run_status,
                session.native_session_id, session.status AS session_status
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
              LEFT JOIN workspace_agent_session session ON session.id = run.session_id
              WHERE head.position > ${afterPosition}
                AND head.position = (
                  SELECT MIN(candidate.position) FROM workspace_follow_up_queue candidate
                  WHERE candidate.conversation_id = head.conversation_id
                )
              ORDER BY head.position LIMIT ${limit}
            `
            const items = yield* Effect.forEach(rows, row =>
              Effect.gen(function* () {
                const queued = yield* decodeQueuedFollowUp(row as Record<string, unknown>)
                const context = row.run_status
                  ? {
                      projectId: String(row.project_id),
                      checkoutId: String(row.checkout_id),
                      driverId: String(row.driver_id),
                      connectionId: String(row.connection_id),
                      generation: Number(row.generation),
                      nativeSessionId: row.native_session_id === null ? null : String(row.native_session_id),
                      sessionStatus: row.session_status === null ? null : String(row.session_status),
                      runStatus: String(row.run_status),
                    }
                  : null
                return yield* Schema.decodeUnknownEffect(queuedFollowUpHeadSchema)({ ...queued, context }).pipe(
                  Effect.mapError(() => safeError('invalid-data', 'Stored follow-up head context failed validation')),
                )
              }),
            )
            return readPage(items, Number(counts[0]?.total ?? 0), Number(counts[0]?.remaining ?? 0))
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
            const worker =
              yield* sql`SELECT retired_epoch, allocated_epoch FROM workspace_worker_epoch WHERE singleton = 1`
            const retiredEpoch = Number(worker[0]?.retired_epoch ?? 0)
            const allocatedEpoch = Number(worker[0]?.allocated_epoch ?? 0)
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
        yield* Schema.decodeUnknownEffect(beginRunCommandSchema)(command).pipe(
          Effect.mapError(() => safeError('invalid-data', 'Promotion Run command is invalid')),
        )
        if (command.conversationId !== conversationId)
          return yield* Effect.fail(safeError('membership-conflict', 'Promotion Conversation does not match the Run'))
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { key: commandKey, prior } = yield* lookupReceipt(command.commandId)
            if (prior[0]) {
              if (
                !matchesReceipt(String(prior[0].fingerprint), 'promoteFollowUp', command) ||
                prior[0].promotion_payload == null
              )
                return yield* Effect.fail(
                  safeError('command-conflict', 'Command ID was already used with different input'),
                )
              const promoted = yield* decodeJson(promotedFollowUpSchema)(String(prior[0].promotion_payload))
              return { ...promoted, receipt: { ...promoted.receipt, replayed: true } }
            }
            const active =
              yield* sql`SELECT r.id FROM workspace_agent_run r JOIN workspace_dispatch_intent i ON i.run_id = r.id WHERE i.conversation_id = ${conversationId} AND r.status NOT IN ('completed', 'failed', 'interrupted') AND i.state NOT IN ('settled', 'failed') LIMIT 1`
            if (active.length > 0) return null
            yield* sql`UPDATE workspace_follow_up_queue SET held = 0 WHERE conversation_id = ${conversationId}`
            const head =
              yield* sql`SELECT position, payload FROM workspace_follow_up_queue WHERE conversation_id = ${conversationId} ORDER BY position LIMIT 1`
            if (!head[0]) return null
            const followUpCommand = yield* decodeJson(enqueueFollowUpCommandSchema)(String(head[0].payload))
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
              position: Number(head[0].position),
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
              // A queued delegation wake keeps its origin through promotion.
              ...(followUp.origin === 'delegation'
                ? { origin: 'delegation' as const, delegationId: followUp.delegationId }
                : {}),
              // A chat message keeps its sender through promotion.
              ...(followUp.origin === 'chat' && followUp.chatSender
                ? { origin: 'chat' as const, chatSender: followUp.chatSender }
                : {}),
            })
            if (receipt.replayed)
              return yield* Effect.fail(safeError('command-conflict', 'Promotion requires a new Run command'))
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
