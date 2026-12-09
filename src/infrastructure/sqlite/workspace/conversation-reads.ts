import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import { decodeEventData, decodeStoredEvent } from '@/infrastructure/sqlite/workspace/execution-records.js'
import { decodeEntityPageOptions, summarize } from '@/infrastructure/sqlite/workspace/read-paging.js'
import { fingerprint } from '@/infrastructure/sqlite/workspace/receipts.js'
import {
  decodeJson,
  encode,
  safeError,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import { chatMessageSenderSchema } from '@/shared/schemas/chat-messages.js'
import { delegationRecordSchema } from '@/shared/schemas/delegation.js'
import { agentCapabilitiesSchema, agentDriverEventSchema } from '@/shared/schemas/execution.js'
import { promptAttachmentsSchema } from '@/shared/schemas/prompt-context.js'
import {
  agentRunIdSchema,
  projectSchema,
  taskIdSchema,
  taskSchema,
  workspaceCheckoutSchema,
} from '@/shared/schemas/workspace.js'
import {
  WORKSPACE_STORE_READ_BYTE_CAPACITY,
  workspaceConversationMessageSchema,
  type WorkspaceConversationPageItem,
  workspaceConversationPageItemSchema,
  workspaceConversationPageOptionsSchema,
  workspaceConversationPageSchema,
  workspaceConversationReadSchema,
  workspaceEventPageOptionsSchema,
  type WorkspaceExecutionEvent,
  workspaceNativeAgentSessionSchema,
  workspacePayloadPageOptionsSchema,
  type WorkspacePendingRuntimeRequest,
  workspacePendingRuntimeRequestPageOptionsSchema,
  workspacePendingRuntimeRequestPageSchema,
  workspacePendingRuntimeRequestSchema,
  WorkspaceStoreError,
} from '@/shared/schemas/workspace-store.js'

const decodeNativeSession = Effect.fnUntraced(function* (row: Record<string, unknown>) {
  return yield* Schema.decodeUnknownEffect(workspaceNativeAgentSessionSchema)({
    id: row.id,
    taskId: row.task_id,
    conversationId: row.conversation_id,
    checkoutId: row.checkout_id,
    driverId: row.driver_id,
    connectionId: row.connection_id,
    nativeSessionId: row.native_session_id,
    generation: Number(row.generation),
    status: row.status,
    ...(row.capabilities ? { capabilities: yield* decodeJson(agentCapabilitiesSchema)(String(row.capabilities)) } : {}),
  }).pipe(Effect.mapError(() => safeError('invalid-data', 'Stored native Agent Session failed validation')))
})

/** Wake messages carry their origin and a bounded summary of the Delegated Task; ordinary messages add nothing. */
/** Wake messages carry their origin and a bounded summary of the Delegated Task; ordinary messages add nothing. */
const messageOriginFields = Effect.fnUntraced(function* (row: Record<string, unknown>) {
  if (row.message_origin === 'chat' && row.message_chat_sender != null)
    return {
      origin: 'chat' as const,
      chatSender: yield* decodeJson(chatMessageSenderSchema)(String(row.message_chat_sender)),
    }
  if (row.message_origin !== 'delegation' || row.message_delegation == null) return {}
  const record = yield* decodeJson(delegationRecordSchema)(String(row.message_delegation))
  return {
    origin: 'delegation' as const,
    delegation: {
      delegationId: record.id,
      childTaskId: record.childTaskId,
      title: record.title,
      status: record.status,
    },
  }
})

export function makeConversationReads(ctx: WorkspaceStoreContext) {
  const { sql, guard } = ctx

  const requireTask = Effect.fnUntraced(function* (taskId: string) {
    const rows = yield* sql`SELECT id, project_id, payload FROM workspace_task WHERE id = ${taskId}`
    if (!rows[0]) return yield* Effect.fail(safeError('not-found', 'Task does not exist'))
    const task = yield* decodeJson(taskSchema)(String(rows[0].payload))
    if (task.id !== taskId || task.projectId !== rows[0].project_id)
      return yield* Effect.fail(safeError('invalid-data', 'Stored Task identity failed validation'))
    return task
  })

  const readWorkspacePayload: WorkspaceStore['Service']['readWorkspacePayload'] = (reference, afterOffset, limit) =>
    guard(
      Effect.gen(function* () {
        yield* Schema.decodeUnknownEffect(workspacePayloadPageOptionsSchema)({ reference, afterOffset, limit }).pipe(
          Effect.mapError(() => safeError('invalid-data', 'Workspace payload reference or cursor is invalid')),
        )
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            let value: unknown
            switch (reference.kind) {
              case 'event': {
                const rows =
                  yield* sql`SELECT sequence, schema_version, kind, run_id, task_id, generation, occurred_at, payload FROM workspace_execution_event WHERE sequence = ${reference.id}`
                if (!rows[0]) return yield* Effect.fail(safeError('not-found', 'Workspace event does not exist'))
                value = yield* decodeStoredEvent(rows[0])
                break
              }
              case 'message': {
                const rows =
                  yield* sql`SELECT id, content, created_at, attachments FROM workspace_message WHERE id = ${reference.id} AND role = 'user'`
                if (!rows[0]) return yield* Effect.fail(safeError('not-found', 'Conversation message does not exist'))
                value = yield* Schema.decodeUnknownEffect(workspaceConversationMessageSchema)({
                  id: rows[0].id,
                  content: rows[0].content,
                  attachments: yield* decodeJson(promptAttachmentsSchema)(String(rows[0].attachments ?? '[]')),
                  createdAt: rows[0].created_at,
                }).pipe(
                  Effect.mapError(() => safeError('invalid-data', 'Stored Conversation message failed validation')),
                )
                break
              }
              case 'agentSession': {
                const rows =
                  yield* sql`SELECT * FROM workspace_agent_session WHERE id = ${reference.id} AND native_session_id IS NOT NULL`
                if (!rows[0]) return yield* Effect.fail(safeError('not-found', 'Agent Session does not exist'))
                value = yield* decodeNativeSession(rows[0])
                break
              }
              default: {
                const tables = {
                  project: 'workspace_project',
                  checkout: 'workspace_checkout',
                  task: 'workspace_task',
                  conversation: 'workspace_conversation',
                } as const
                const rows =
                  yield* sql`SELECT id, payload FROM ${sql(tables[reference.kind])} WHERE id = ${reference.id}`
                if (!rows[0]) return yield* Effect.fail(safeError('not-found', 'Workspace entity does not exist'))
                switch (reference.kind) {
                  case 'project':
                    value = yield* decodeJson(projectSchema)(String(rows[0].payload))
                    break
                  case 'checkout':
                    value = yield* decodeJson(workspaceCheckoutSchema)(String(rows[0].payload))
                    break
                  case 'task':
                    value = yield* decodeJson(taskSchema)(String(rows[0].payload))
                    break
                  case 'conversation':
                    value = yield* decodeJson(workspaceConversationReadSchema)(String(rows[0].payload))
                    break
                }
              }
            }
            if (fingerprint(value) !== reference.digest)
              return yield* Effect.fail(safeError('invalid-data', 'Workspace payload reference is stale'))
            const json = encode(value)
            if (afterOffset > json.length)
              return yield* Effect.fail(safeError('invalid-data', 'Workspace payload cursor is invalid'))
            const end = Math.min(afterOffset + limit, json.length)
            return {
              json: json.slice(afterOffset, end),
              total: json.length,
              nextAfterOffset: end < json.length ? end : null,
              truncated: end < json.length,
            }
          }),
        )
      }),
    )

  const pageEvents: WorkspaceStore['Service']['pageEvents'] = (afterSequence, limit, throughSequence) =>
    guard(
      Effect.gen(function* () {
        yield* Schema.decodeUnknownEffect(workspaceEventPageOptionsSchema)({
          afterSequence,
          limit,
          throughSequence,
        }).pipe(Effect.mapError(() => safeError('invalid-data', 'Event cursor or page limit is invalid')))
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const high =
              yield* sql`SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'workspace_execution_event'), 0) AS high`
            const latestSequence = Number(high[0]?.high ?? 0)
            if (throughSequence !== undefined && throughSequence > latestSequence)
              return yield* Effect.fail(safeError('invalid-data', 'Event high watermark is invalid'))
            const highWatermark = throughSequence ?? latestSequence
            const events: Array<WorkspaceExecutionEvent> = []
            let cursor = afterSequence
            let encodedBytes = 1024
            for (let index = 0; index < limit && cursor < highWatermark; index += 1) {
              const rows =
                yield* sql`SELECT sequence, schema_version, kind, run_id, task_id, generation, occurred_at, payload FROM workspace_execution_event WHERE sequence = ${cursor + 1}`
              const row = rows[0] as Record<string, unknown> | undefined
              // Purges remove the event and its identities. A missing allocated sequence still occupies a feed slot.
              const event: WorkspaceExecutionEvent = row
                ? summarize(yield* decodeStoredEvent(row), 'event', String(row.sequence))
                : {
                    sequence: cursor + 1,
                    schemaVersion: 1,
                    kind: 'driverEvent',
                    runId: agentRunIdSchema.make('purged'),
                    taskId: taskIdSchema.make('purged'),
                    generation: 1,
                    occurredAt: '1970-01-01T00:00:00Z',
                    data: { purged: true },
                  }
              const nextBytes = Buffer.byteLength(JSON.stringify(event), 'utf8') + 1
              if (encodedBytes + nextBytes > WORKSPACE_STORE_READ_BYTE_CAPACITY) {
                if (events.length === 0)
                  return yield* Effect.fail(
                    safeError('invalid-data', 'Stored workspace event exceeds the read page byte limit'),
                  )
                break
              }
              events.push(event)
              encodedBytes += nextBytes
              cursor = event.sequence
            }
            const hasMore = cursor < highWatermark
            return { events, highWatermark, nextAfterSequence: hasMore ? cursor : null, hasMore }
          }),
        )
      }),
    )

  const listNativeAgentSessions: WorkspaceStore['Service']['listNativeAgentSessions'] = (taskId, options) =>
    guard(
      Effect.gen(function* () {
        const { afterId, limit } = yield* decodeEntityPageOptions(options)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* requireTask(taskId)
            const counts =
              yield* sql`SELECT COUNT(*) AS total FROM workspace_agent_session WHERE task_id = ${taskId} AND native_session_id IS NOT NULL`
            const rows =
              yield* sql`SELECT * FROM workspace_agent_session WHERE task_id = ${taskId} AND native_session_id IS NOT NULL AND id > ${afterId} ORDER BY id LIMIT ${limit + 1}`
            const items = []
            let bytes = 1024
            for (const row of rows.slice(0, limit)) {
              const item = summarize(yield* decodeNativeSession(row), 'agentSession', String(row.id))
              const size = Buffer.byteLength(encode(item), 'utf8') + 1
              if (bytes + size > WORKSPACE_STORE_READ_BYTE_CAPACITY) break
              items.push(item)
              bytes += size
            }
            const truncated = rows.length > items.length
            return {
              items,
              total: Number(counts[0]?.total ?? 0),
              truncated,
              nextAfterId: truncated ? (items.at(-1)?.id ?? null) : null,
            }
          }),
        )
      }),
    )

  const listPendingRuntimeRequests: WorkspaceStore['Service']['listPendingRuntimeRequests'] = (
    taskId,
    afterSequence,
    limit,
  ) =>
    guard(
      Effect.gen(function* () {
        yield* Schema.decodeUnknownEffect(workspacePendingRuntimeRequestPageOptionsSchema)({
          afterSequence,
          limit,
        }).pipe(Effect.mapError(() => safeError('invalid-data', 'Pending request cursor or limit is invalid')))
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* requireTask(taskId)
            let rows =
              yield* sql`SELECT s.run_id, r.task_id, e.sequence, e.payload FROM workspace_driver_request_state s JOIN workspace_agent_run r ON r.id = s.run_id LEFT JOIN workspace_execution_event e ON e.sequence = (SELECT MAX(p.sequence) FROM workspace_execution_event p WHERE p.run_id = s.run_id AND p.kind = 'driverEvent' AND CASE WHEN json_valid(p.payload) THEN json_extract(p.payload, '$.event.kind') = 'requestPending' AND json_extract(p.payload, '$.event.request.requestId') = s.request_id ELSE 0 END) WHERE s.state = 'pending' AND r.task_id = ${taskId} AND (e.sequence > ${afterSequence} OR e.sequence IS NULL) ORDER BY e.sequence LIMIT 1`
            const countRows =
              yield* sql`SELECT COUNT(*) AS total FROM workspace_driver_request_state s JOIN workspace_agent_run r ON r.id = s.run_id WHERE s.state = 'pending' AND r.task_id = ${taskId}`
            const total = Number(countRows[0]?.total ?? 0)
            const items: Array<WorkspacePendingRuntimeRequest> = []
            let cursor = afterSequence
            let hasMore = false
            let bytes = 512
            for (let index = 0; index < limit && rows[0]; index += 1) {
              const row = rows[0] as Record<string, unknown>
              const data = yield* decodeEventData('driverEvent', String(row.payload))
              const request = yield* Schema.decodeUnknownEffect(agentDriverEventSchema)(data.event).pipe(
                Effect.flatMap(event =>
                  event.kind === 'requestPending'
                    ? Effect.succeed(event.request)
                    : Effect.fail(safeError('invalid-data', 'Pending request event failed validation')),
                ),
                Effect.mapError(error =>
                  error instanceof WorkspaceStoreError
                    ? error
                    : safeError('invalid-data', 'Pending request event failed validation'),
                ),
              )
              if (request.runId !== row.run_id)
                return yield* Effect.fail(
                  safeError('invalid-data', 'Stored pending request membership failed validation'),
                )
              const storedItem = yield* Schema.decodeUnknownEffect(workspacePendingRuntimeRequestSchema)({
                runId: row.run_id,
                taskId: row.task_id,
                sequence: Number(row.sequence),
                request,
              }).pipe(Effect.mapError(() => safeError('invalid-data', 'Stored pending request failed validation')))
              const eventRows =
                yield* sql`SELECT sequence, schema_version, kind, run_id, task_id, generation, occurred_at, payload FROM workspace_execution_event WHERE sequence = ${storedItem.sequence}`
              if (!eventRows[0])
                return yield* Effect.fail(safeError('invalid-data', 'Stored pending request event is missing'))
              const sourceEvent = yield* decodeStoredEvent(eventRows[0])
              const summarizedRequest = summarize(storedItem.request, 'event', String(storedItem.sequence))
              const item = summarizedRequest.payloadRef
                ? {
                    ...storedItem,
                    request: summarizedRequest,
                    payloadTruncated: true as const,
                    payloadRef: { ...summarizedRequest.payloadRef, digest: fingerprint(sourceEvent) },
                  }
                : storedItem
              const itemBytes = Buffer.byteLength(encode(item), 'utf8') + 1
              if (bytes + itemBytes > WORKSPACE_STORE_READ_BYTE_CAPACITY) {
                if (items.length === 0)
                  return yield* Effect.fail(
                    safeError('invalid-data', 'Stored pending request exceeds the read page byte limit'),
                  )
                hasMore = true
                break
              }
              items.push(item)
              bytes += itemBytes
              cursor = item.sequence
              const nextRows =
                yield* sql`SELECT s.run_id, r.task_id, e.sequence, e.payload FROM workspace_driver_request_state s JOIN workspace_agent_run r ON r.id = s.run_id LEFT JOIN workspace_execution_event e ON e.sequence = (SELECT MAX(p.sequence) FROM workspace_execution_event p WHERE p.run_id = s.run_id AND p.kind = 'driverEvent' AND CASE WHEN json_valid(p.payload) THEN json_extract(p.payload, '$.event.kind') = 'requestPending' AND json_extract(p.payload, '$.event.request.requestId') = s.request_id ELSE 0 END) WHERE s.state = 'pending' AND r.task_id = ${taskId} AND (e.sequence > ${cursor} OR e.sequence IS NULL) ORDER BY e.sequence LIMIT 1`
              if (index + 1 >= limit || !nextRows[0]) {
                hasMore = !!nextRows[0]
                break
              }
              rows = nextRows
            }
            return yield* Schema.decodeUnknownEffect(workspacePendingRuntimeRequestPageSchema)({
              items,
              total,
              nextAfterSequence: hasMore ? cursor : null,
              hasMore,
            }).pipe(Effect.mapError(() => safeError('invalid-data', 'Pending request page failed validation')))
          }),
        )
      }),
    )

  const readConversationPage: WorkspaceStore['Service']['readConversationPage'] = (
    conversationId,
    afterSequence,
    limit,
    throughSequence,
    paging,
  ) =>
    guard(
      Effect.gen(function* () {
        yield* Schema.decodeUnknownEffect(workspaceConversationPageOptionsSchema)({
          afterSequence,
          limit,
          throughSequence,
          ...paging,
        }).pipe(Effect.mapError(() => safeError('invalid-data', 'Conversation cursor or page limit is invalid')))
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const conversations =
              yield* sql`SELECT id, task_id, payload FROM workspace_conversation WHERE id = ${conversationId}`
            if (!conversations[0]) return yield* Effect.fail(safeError('not-found', 'Conversation does not exist'))
            const conversation = yield* decodeJson(workspaceConversationReadSchema)(String(conversations[0].payload))
            if (conversation.id !== conversationId || conversation.taskId !== conversations[0].task_id)
              return yield* Effect.fail(safeError('invalid-data', 'Stored Conversation membership failed validation'))
            const highs =
              yield* sql`SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'workspace_execution_event'), 0) AS high`
            const latestSequence = Number(highs[0]?.high ?? 0)
            if (throughSequence !== undefined && throughSequence > latestSequence)
              return yield* Effect.fail(safeError('invalid-data', 'Conversation high watermark is invalid'))
            const highWatermark = throughSequence ?? latestSequence
            const items: Array<WorkspaceConversationPageItem> = []
            let hasMore = false
            let bytes = 1024
            if (paging?.direction === 'backward') {
              let beforeSequence = paging.beforeSequence ?? highWatermark
              for (let index = 0; index < limit; index += 1) {
                if (beforeSequence < 1) break
                const rows =
                  yield* sql`SELECT e.sequence, e.schema_version, e.kind, e.run_id, e.task_id, e.generation, e.occurred_at, e.payload, m.id AS message_id, m.content AS message_content, m.created_at AS message_created_at, m.attachments AS message_attachments, m.origin AS message_origin, m.chat_sender AS message_chat_sender, d.payload AS message_delegation FROM workspace_execution_event e JOIN workspace_dispatch_intent i ON i.run_id = e.run_id LEFT JOIN workspace_message m ON m.run_id = e.run_id AND m.role = 'user' AND e.kind = 'runQueued' LEFT JOIN workspace_delegation d ON d.id = m.delegation_id WHERE i.conversation_id = ${conversationId} AND e.sequence <= ${beforeSequence} AND e.sequence <= ${highWatermark} ORDER BY e.sequence DESC LIMIT 1`
                const row = rows[0] as Record<string, unknown> | undefined
                if (!row) break
                const storedEvent = yield* decodeStoredEvent(row)
                const event = summarize(storedEvent, 'event', String(storedEvent.sequence))
                const userMessage =
                  row.message_id === null || row.message_id === undefined
                    ? undefined
                    : {
                        id: row.message_id,
                        content: row.message_content,
                        attachments: yield* decodeJson(promptAttachmentsSchema)(
                          String(row.message_attachments ?? '[]'),
                        ),
                        createdAt: row.message_created_at,
                        ...(yield* messageOriginFields(row)),
                      }
                const item = yield* Schema.decodeUnknownEffect(workspaceConversationPageItemSchema)({
                  event,
                  ...(userMessage ? { userMessage: summarize(userMessage, 'message', String(userMessage.id)) } : {}),
                }).pipe(
                  Effect.mapError(() => safeError('invalid-data', 'Stored Conversation message failed validation')),
                )
                const itemBytes = Buffer.byteLength(encode(item), 'utf8') + 1
                if (bytes + itemBytes > WORKSPACE_STORE_READ_BYTE_CAPACITY) {
                  if (items.length === 0)
                    return yield* Effect.fail(
                      safeError('invalid-data', 'Stored Conversation item exceeds the read page byte limit'),
                    )
                  hasMore = true
                  break
                }
                items.push(item)
                bytes += itemBytes
                beforeSequence = event.sequence - 1
              }
              const lastItem = items.at(-1)
              const nextBeforeSequence = lastItem === undefined ? null : lastItem.event.sequence - 1
              if (!hasMore && nextBeforeSequence !== null && nextBeforeSequence > 0) {
                const more =
                  yield* sql`SELECT 1 AS found FROM workspace_execution_event e JOIN workspace_dispatch_intent i ON i.run_id = e.run_id WHERE i.conversation_id = ${conversationId} AND e.sequence <= ${nextBeforeSequence} AND e.sequence <= ${highWatermark} LIMIT 1`
                hasMore = more.length > 0
              }
              items.reverse()
              return yield* Schema.decodeUnknownEffect(workspaceConversationPageSchema)({
                items,
                highWatermark,
                nextAfterSequence: null,
                nextBeforeSequence: hasMore ? nextBeforeSequence : null,
                hasMore,
              }).pipe(Effect.mapError(() => safeError('invalid-data', 'Conversation page failed validation')))
            }

            let cursor = afterSequence
            for (let index = 0; index < limit; index += 1) {
              const rows =
                yield* sql`SELECT e.sequence, e.schema_version, e.kind, e.run_id, e.task_id, e.generation, e.occurred_at, e.payload, m.id AS message_id, m.content AS message_content, m.created_at AS message_created_at, m.attachments AS message_attachments, m.origin AS message_origin, m.chat_sender AS message_chat_sender, d.payload AS message_delegation FROM workspace_execution_event e JOIN workspace_dispatch_intent i ON i.run_id = e.run_id LEFT JOIN workspace_message m ON m.run_id = e.run_id AND m.role = 'user' AND e.kind = 'runQueued' LEFT JOIN workspace_delegation d ON d.id = m.delegation_id WHERE i.conversation_id = ${conversationId} AND e.sequence > ${cursor} AND e.sequence <= ${highWatermark} ORDER BY e.sequence LIMIT 1`
              const row = rows[0] as Record<string, unknown> | undefined
              if (!row) break
              const storedEvent = yield* decodeStoredEvent(row)
              const event = summarize(storedEvent, 'event', String(storedEvent.sequence))
              const userMessage =
                row.message_id === null || row.message_id === undefined
                  ? undefined
                  : {
                      id: row.message_id,
                      content: row.message_content,
                      attachments: yield* decodeJson(promptAttachmentsSchema)(String(row.message_attachments ?? '[]')),
                      createdAt: row.message_created_at,
                      ...(yield* messageOriginFields(row)),
                    }
              const item = yield* Schema.decodeUnknownEffect(workspaceConversationPageItemSchema)({
                event,
                ...(userMessage ? { userMessage: summarize(userMessage, 'message', String(userMessage.id)) } : {}),
              }).pipe(Effect.mapError(() => safeError('invalid-data', 'Stored Conversation message failed validation')))
              const itemBytes = Buffer.byteLength(encode(item), 'utf8') + 1
              if (bytes + itemBytes > WORKSPACE_STORE_READ_BYTE_CAPACITY) {
                if (items.length === 0)
                  return yield* Effect.fail(
                    safeError('invalid-data', 'Stored Conversation item exceeds the read page byte limit'),
                  )
                hasMore = true
                break
              }
              items.push(item)
              bytes += itemBytes
              cursor = event.sequence
            }
            if (!hasMore && cursor < highWatermark) {
              const more =
                yield* sql`SELECT 1 AS found FROM workspace_execution_event e JOIN workspace_dispatch_intent i ON i.run_id = e.run_id WHERE i.conversation_id = ${conversationId} AND e.sequence > ${cursor} AND e.sequence <= ${highWatermark} LIMIT 1`
              hasMore = more.length > 0
            }
            return yield* Schema.decodeUnknownEffect(workspaceConversationPageSchema)({
              items,
              highWatermark,
              nextAfterSequence: hasMore ? cursor : null,
              hasMore,
            }).pipe(Effect.mapError(() => safeError('invalid-data', 'Conversation page failed validation')))
          }),
        )
      }),
    )

  return { readWorkspacePayload, pageEvents, listNativeAgentSessions, listPendingRuntimeRequests, readConversationPage }
}

export type ConversationReads = ReturnType<typeof makeConversationReads>
