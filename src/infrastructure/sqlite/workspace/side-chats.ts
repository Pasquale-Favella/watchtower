import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import type { DispatchOwnership } from '@/infrastructure/sqlite/workspace/dispatch-ownership.js'
import { appendEvent } from '@/infrastructure/sqlite/workspace/execution-records.js'
import type { Outbox } from '@/infrastructure/sqlite/workspace/outbox.js'
import { receiptKey } from '@/infrastructure/sqlite/workspace/receipts.js'
import {
  decodeInput,
  encode,
  payloadColumn,
  safeError,
  storedData,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import type { AgentRunId, ConversationId } from '@/shared/schemas/workspace.js'
import {
  type ConsumeSideChatBringBackCommand,
  consumeSideChatBringBackCommandSchema,
  type DeleteSideChatTaskCommand,
  deleteSideChatTaskCommandSchema,
  type SideChatBringBackOutcome,
  type SideChatBringBackRecord,
  sideChatBringBackRecordSchema,
} from '@/shared/schemas/workspace-store.js'

const bringBackRow = payloadColumn(sideChatBringBackRecordSchema)
const decodeBringBackRecord = decodeInput(sideChatBringBackRecordSchema, 'Side chat bring-back data is invalid')
const decodeConsumeCommand = decodeInput(
  consumeSideChatBringBackCommandSchema,
  'Side chat bring-back command is invalid',
)
const decodeDeleteCommand = decodeInput(deleteSideChatTaskCommandSchema, 'Side chat delete command is invalid')

export function makeSideChats(
  ctx: WorkspaceStoreContext,
  deps: Pick<DispatchOwnership, 'loadOwnedDispatch'> & Pick<Outbox, 'enqueueFollowUpPump'>,
) {
  const { sql, guard } = ctx
  const { loadOwnedDispatch, enqueueFollowUpPump } = deps

  // Side chat bring-back: a pending transfer on the parent Conversation, consumed by its next Run.

  const writeBringBack = (record: SideChatBringBackRecord) =>
    sql`UPDATE workspace_side_chat_bring_back SET status = ${record.status}, payload = ${encode(record)}, consumed_run_id = ${record.consumedRunId} WHERE id = ${record.id}`

  const findPendingBringBack = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: bringBackRow,
    execute: parentConversationId =>
      sql`SELECT payload FROM workspace_side_chat_bring_back WHERE parent_conversation_id = ${parentConversationId} AND status = 'pending'`,
  })

  const findConsumedBringBacks = SqlSchema.findAll({
    Request: Schema.String,
    Result: bringBackRow,
    execute: runId =>
      sql`SELECT payload FROM workspace_side_chat_bring_back WHERE consumed_run_id = ${runId} AND status = 'consumed'`,
  })

  const findConsumedBringBack = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: bringBackRow,
    execute: runId =>
      sql`SELECT payload FROM workspace_side_chat_bring_back WHERE consumed_run_id = ${runId} AND status = 'consumed' LIMIT 1`,
  })

  const findPendingBringBacksOfSideChat = SqlSchema.findAll({
    Request: Schema.String,
    Result: bringBackRow,
    execute: sideChatId =>
      sql`SELECT payload FROM workspace_side_chat_bring_back WHERE side_chat_id = ${sideChatId} AND status = 'pending'`,
  })

  const pendingBringBackFor = Effect.fnUntraced(function* (parentConversationId: string) {
    const row = yield* storedData(findPendingBringBack(parentConversationId))
    return Option.isSome(row) ? row.value.payload : null
  })

  // A pre-submit failure never reached the driver, so its consumed bring-back waits for the next Run. The release owes a
  // follow-up pump, so a queued follow-up of the parent that is free to run carries it.
  const releaseSideChatBringBacks = Effect.fnUntraced(function* (runId: string) {
    const rows = yield* storedData(findConsumedBringBacks(runId))
    let released = false
    for (const { payload: record } of rows) {
      const pending = yield* pendingBringBackFor(record.parentConversationId)
      released ||= !pending
      yield* writeBringBack(
        pending
          ? { ...record, status: 'superseded', consumedRunId: null, consumedAt: null }
          : { ...record, status: 'pending', consumedRunId: null, consumedAt: null },
      )
    }
    if (released) yield* enqueueFollowUpPump('bring-back-released')
  })

  const recordSideChatBringBackInTransaction = Effect.fnUntraced(function* (decoded: SideChatBringBackRecord) {
    const busy = yield* sql`
      SELECT 1 FROM workspace_agent_run r
      JOIN workspace_dispatch_intent i ON i.run_id = r.id
      WHERE i.conversation_id = ${decoded.parentConversationId}
        AND r.status IN ('queued', 'starting', 'running', 'awaitingInput', 'interruptRequested')
      LIMIT 1
    `
    const queued =
      yield* sql`SELECT 1 FROM workspace_follow_up_queue WHERE conversation_id = ${decoded.parentConversationId} LIMIT 1`
    if (busy[0] || queued[0]) return { _tag: 'parent-busy' } as const
    const pending = yield* pendingBringBackFor(decoded.parentConversationId)
    if (pending && pending.sideChatId !== decoded.sideChatId)
      return { _tag: 'bring-back-pending', pendingSideChatId: pending.sideChatId } as const
    if (pending) yield* writeBringBack({ ...pending, status: 'superseded' })
    const recorded: SideChatBringBackRecord = { ...decoded, status: 'pending', consumedRunId: null, consumedAt: null }
    yield* sql`INSERT INTO workspace_side_chat_bring_back (id, parent_conversation_id, side_chat_id, status, payload, created_at, consumed_run_id) VALUES (${recorded.id}, ${recorded.parentConversationId}, ${recorded.sideChatId}, 'pending', ${encode(recorded)}, ${recorded.createdAt}, NULL)`
    return { _tag: 'recorded', record: recorded, supersedesId: pending?.id ?? null } as const
  })

  const recordSideChatBringBack = (record: SideChatBringBackRecord) =>
    guard(
      Effect.gen(function* () {
        const decoded = yield* decodeBringBackRecord(record)
        const outcome: SideChatBringBackOutcome = yield* sql.withTransaction(
          recordSideChatBringBackInTransaction(decoded),
        )
        return outcome
      }),
    )

  const consumeSideChatBringBack = (runId: AgentRunId, command: ConsumeSideChatBringBackCommand) =>
    guard(
      Effect.gen(function* () {
        const decoded = yield* decodeConsumeCommand(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { row, run } = yield* loadOwnedDispatch(runId, decoded.ownerEpoch)
            if (row.state !== 'claimed')
              return yield* Effect.fail(safeError('invalid-transition', 'Side chat bring-back requires a claimed Run'))
            const consumed = yield* storedData(findConsumedBringBack(runId))
            if (Option.isSome(consumed)) return consumed.value.payload
            const pending = yield* pendingBringBackFor(String(row.conversation_id))
            if (!pending) return null
            const next: SideChatBringBackRecord = {
              ...pending,
              status: 'consumed',
              consumedRunId: run.id,
              consumedAt: decoded.occurredAt,
            }
            yield* writeBringBack(next)
            yield* appendEvent(run, 'sideChatBringBack', decoded.occurredAt, {
              bringBackId: pending.id,
              sideChatId: pending.sideChatId,
              sourceRunId: pending.sourceRunId,
              title: pending.title,
            })
            return next
          }),
        )
      }),
    )

  const readPendingSideChatBringBack = (conversationId: ConversationId) => guard(pendingBringBackFor(conversationId))

  const deleteSideChatTask = (command: DeleteSideChatTaskCommand) =>
    guard(
      Effect.gen(function* () {
        const decoded = yield* decodeDeleteCommand(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const id = decoded.sideTaskId
            const tasks = yield* sql`SELECT id FROM workspace_task WHERE id = ${id} AND side_chat = 1`
            if (tasks[0]) {
              if (decoded.onlyIfUnused) {
                // A Run that failed before its driver opened a native session did no agent work.
                const active =
                  yield* sql`SELECT 1 FROM workspace_agent_run WHERE task_id = ${id} AND status <> 'failed' LIMIT 1`
                const native =
                  yield* sql`SELECT 1 FROM workspace_agent_session WHERE task_id = ${id} AND native_session_id IS NOT NULL LIMIT 1`
                if (active[0] || native[0]) return false
              }
              yield* sql`DELETE FROM workspace_driver_event_identity WHERE run_id IN (SELECT id FROM workspace_agent_run WHERE task_id = ${id})`
              yield* sql`DELETE FROM workspace_driver_request_state WHERE run_id IN (SELECT id FROM workspace_agent_run WHERE task_id = ${id})`
              yield* sql`DELETE FROM workspace_request_response_intent WHERE run_id IN (SELECT id FROM workspace_agent_run WHERE task_id = ${id})`
              yield* sql`DELETE FROM workspace_steer_intent WHERE run_id IN (SELECT id FROM workspace_agent_run WHERE task_id = ${id})`
              yield* sql`DELETE FROM workspace_message WHERE conversation_id IN (SELECT id FROM workspace_conversation WHERE task_id = ${id})`
              yield* sql`DELETE FROM workspace_follow_up_queue WHERE task_id = ${id}`
              yield* sql`DELETE FROM workspace_dispatch_intent WHERE task_id = ${id}`
              yield* sql`DELETE FROM workspace_execution_event WHERE task_id = ${id}`
              yield* sql`DELETE FROM workspace_agent_run WHERE task_id = ${id}`
              yield* sql`DELETE FROM workspace_agent_session WHERE task_id = ${id}`
              yield* sql`DELETE FROM workspace_conversation WHERE task_id = ${id}`
              yield* sql`DELETE FROM workspace_task WHERE id = ${id}`
              // The side chat's createTask receipt would otherwise replay a Task that no longer exists.
              yield* sql`DELETE FROM workspace_command_receipt WHERE command_id = ${receiptKey(`create-${decoded.sideChatId}`)}`
            }
            const pending = yield* storedData(findPendingBringBacksOfSideChat(decoded.sideChatId))
            for (const { payload: record } of pending) {
              yield* writeBringBack({ ...record, status: 'cancelled' })
            }
            return true
          }),
        )
      }),
    )

  return {
    releaseSideChatBringBacks,
    recordSideChatBringBack,
    consumeSideChatBringBack,
    readPendingSideChatBringBack,
    deleteSideChatTask,
  }
}

export type SideChats = ReturnType<typeof makeSideChats>
