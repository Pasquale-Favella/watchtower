import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import { decodeEventData } from '@/infrastructure/sqlite/workspace/execution-records.js'
import { decodeEntityPageOptions, summarize } from '@/infrastructure/sqlite/workspace/read-paging.js'
import { fingerprint } from '@/infrastructure/sqlite/workspace/receipts.js'
import {
  decodeInput,
  decodeJson,
  encode,
  orInvalidData,
  orNotFound,
  payloadColumn,
  safeError,
  storedData,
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
  recordDriverEventCommandSchema,
  WORKSPACE_STORE_READ_BYTE_CAPACITY,
  workspaceConversationMessageSchema,
  type WorkspaceConversationPageItem,
  workspaceConversationPageItemSchema,
  workspaceConversationPageOptionsSchema,
  workspaceConversationPageSchema,
  workspaceConversationReadSchema,
  workspaceEventPageOptionsSchema,
  type WorkspaceExecutionEvent,
  workspaceExecutionEventSchema,
  workspaceNativeAgentSessionSchema,
  workspacePayloadPageOptionsSchema,
  type WorkspacePendingRuntimeRequest,
  workspacePendingRuntimeRequestPageOptionsSchema,
  workspacePendingRuntimeRequestPageSchema,
  workspacePendingRuntimeRequestSchema,
  WorkspaceStoreError,
} from '@/shared/schemas/workspace-store.js'

// Row schemas of this module's queries. Columns are aliased to camelCase in SQL so a row decodes straight into them.
// They type the columns only; the stored documents are validated after the row, in the same order as before
// (payload JSON first, then the assembled record), so every failure keeps its message.
const eventColumns = {
  sequence: Schema.Number,
  schemaVersion: Schema.Number,
  kind: Schema.String,
  runId: Schema.String,
  taskId: Schema.String,
  generation: Schema.Number,
  occurredAt: Schema.String,
  payload: Schema.String,
}
const eventRow = Schema.Struct(eventColumns)
type EventRow = typeof eventRow.Type
const conversationItemRow = Schema.Struct({
  ...eventColumns,
  messageId: Schema.NullOr(Schema.String),
  messageContent: Schema.NullOr(Schema.String),
  messageCreatedAt: Schema.NullOr(Schema.String),
  messageAttachments: Schema.NullOr(Schema.String),
  messageOrigin: Schema.NullOr(Schema.String),
  messageChatSender: Schema.NullOr(Schema.String),
  messageDelegation: Schema.NullOr(Schema.String),
})
type ConversationItemRow = typeof conversationItemRow.Type
const nativeSessionRow = Schema.Struct({
  id: Schema.String,
  taskId: Schema.String,
  conversationId: Schema.String,
  checkoutId: Schema.String,
  driverId: Schema.String,
  connectionId: Schema.String,
  nativeSessionId: Schema.String,
  generation: Schema.Number,
  status: Schema.String,
  capabilities: Schema.NullOr(Schema.String),
})
type NativeSessionRow = typeof nativeSessionRow.Type
const userMessageRow = Schema.Struct({
  id: Schema.String,
  content: Schema.String,
  createdAt: Schema.String,
  attachments: Schema.NullOr(Schema.String),
})
const pendingRequestRow = Schema.Struct({
  runId: Schema.String,
  taskId: Schema.String,
  sequence: Schema.NullOr(Schema.Number),
  payload: Schema.NullOr(Schema.String),
})
const taskRow = Schema.Struct({ projectId: Schema.String, payload: Schema.fromJsonString(taskSchema) })
const conversationRow = Schema.Struct({
  taskId: Schema.String,
  payload: Schema.fromJsonString(workspaceConversationReadSchema),
})
/** The payload of a `driverEvent` event, as `decodeEventData` reads it. */
const driverEventPayload = Schema.Struct({
  eventId: recordDriverEventCommandSchema.fields.eventId,
  event: agentDriverEventSchema,
})
const highRow = Schema.Struct({ high: Schema.Number })
const totalRow = Schema.Struct({ total: Schema.Number })

// Untyped input and records assembled from several columns, each failing with its fixed message.
const decodePayloadPageOptions = decodeInput(
  workspacePayloadPageOptionsSchema,
  'Workspace payload reference or cursor is invalid',
)
const decodeEventPageOptions = decodeInput(workspaceEventPageOptionsSchema, 'Event cursor or page limit is invalid')
const decodePendingRequestPageOptions = decodeInput(
  workspacePendingRuntimeRequestPageOptionsSchema,
  'Pending request cursor or limit is invalid',
)
const decodeConversationPageOptions = decodeInput(
  workspaceConversationPageOptionsSchema,
  'Conversation cursor or page limit is invalid',
)
const validateStoredEvent = decodeInput(workspaceExecutionEventSchema, 'Stored workspace event failed validation')
const validateNativeSession = decodeInput(
  workspaceNativeAgentSessionSchema,
  'Stored native Agent Session failed validation',
)
const validateConversationItem = decodeInput(
  workspaceConversationPageItemSchema,
  'Stored Conversation message failed validation',
)

const decodeStoredEvent = Effect.fnUntraced(function* (row: EventRow) {
  const data = yield* decodeEventData(row.kind, row.payload)
  return yield* validateStoredEvent({
    sequence: row.sequence,
    schemaVersion: row.schemaVersion,
    kind: row.kind,
    runId: row.runId,
    taskId: row.taskId,
    generation: row.generation,
    occurredAt: row.occurredAt,
    data,
  })
})

const decodeNativeSession = Effect.fnUntraced(function* (row: NativeSessionRow) {
  const { capabilities, ...session } = row
  return yield* validateNativeSession({
    ...session,
    ...(capabilities ? { capabilities: yield* decodeJson(agentCapabilitiesSchema)(capabilities) } : {}),
  })
})

/** Wake messages carry their origin and a bounded summary of the Delegated Task; ordinary messages add nothing. */
const messageOriginFields = Effect.fnUntraced(function* (row: ConversationItemRow) {
  if (row.messageOrigin === 'chat' && row.messageChatSender != null)
    return {
      origin: 'chat' as const,
      chatSender: yield* decodeJson(chatMessageSenderSchema)(row.messageChatSender),
    }
  if (row.messageOrigin !== 'delegation' || row.messageDelegation == null) return {}
  const record = yield* decodeJson(delegationRecordSchema)(row.messageDelegation)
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

/** One page item: the summarized event and, for a queued Run, the user message that started it. */
const decodeConversationItem = Effect.fnUntraced(function* (row: ConversationItemRow) {
  const storedEvent = yield* decodeStoredEvent(row)
  const event = summarize(storedEvent, 'event', String(storedEvent.sequence))
  const userMessage =
    row.messageId === null
      ? undefined
      : {
          id: row.messageId,
          content: row.messageContent,
          attachments: yield* decodeJson(promptAttachmentsSchema)(row.messageAttachments ?? '[]'),
          createdAt: row.messageCreatedAt,
          ...(yield* messageOriginFields(row)),
        }
  return yield* validateConversationItem({
    event,
    ...(userMessage ? { userMessage: summarize(userMessage, 'message', userMessage.id) } : {}),
  })
})

export function makeConversationReads(ctx: WorkspaceStoreContext) {
  const { sql, guard } = ctx

  // Queries are built once per store, over its connection.
  const findTask = SqlSchema.findOne({
    Request: Schema.String,
    Result: taskRow,
    execute: taskId => sql`SELECT project_id AS "projectId", payload FROM workspace_task WHERE id = ${taskId}`,
  })

  // A payload reference carries the sequence as text; SQLite compares it with the integer column as before.
  const findEvent = SqlSchema.findOneOption({
    Request: Schema.Union([Schema.Number, Schema.String]),
    Result: eventRow,
    execute: sequence => sql`
      SELECT sequence, schema_version AS "schemaVersion", kind, run_id AS "runId", task_id AS "taskId", generation,
        occurred_at AS "occurredAt", payload
      FROM workspace_execution_event WHERE sequence = ${sequence}
    `,
  })

  const findUserMessage = SqlSchema.findOne({
    Request: Schema.String,
    Result: userMessageRow,
    execute: id => sql`
      SELECT id, content, created_at AS "createdAt", attachments
      FROM workspace_message WHERE id = ${id} AND role = 'user'
    `,
  })

  const findNativeSession = SqlSchema.findOne({
    Request: Schema.String,
    Result: nativeSessionRow,
    execute: id => sql`
      SELECT id, task_id AS "taskId", conversation_id AS "conversationId", checkout_id AS "checkoutId",
        driver_id AS "driverId", connection_id AS "connectionId", native_session_id AS "nativeSessionId", generation,
        status, capabilities
      FROM workspace_agent_session WHERE id = ${id} AND native_session_id IS NOT NULL
    `,
  })

  const findNativeSessions = SqlSchema.findAll({
    Request: Schema.Struct({ taskId: Schema.String, afterId: Schema.String, limit: Schema.Number }),
    Result: nativeSessionRow,
    execute: ({ taskId, afterId, limit }) => sql`
      SELECT id, task_id AS "taskId", conversation_id AS "conversationId", checkout_id AS "checkoutId",
        driver_id AS "driverId", connection_id AS "connectionId", native_session_id AS "nativeSessionId", generation,
        status, capabilities
      FROM workspace_agent_session
      WHERE task_id = ${taskId} AND native_session_id IS NOT NULL AND id > ${afterId}
      ORDER BY id LIMIT ${limit}
    `,
  })

  const countNativeSessions = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: totalRow,
    execute: taskId => sql`
      SELECT COUNT(*) AS total FROM workspace_agent_session WHERE task_id = ${taskId} AND native_session_id IS NOT NULL
    `,
  })

  /** The payload document of a workspace entity, by table. */
  const entityPayload = <A>(
    table: 'workspace_project' | 'workspace_checkout' | 'workspace_task' | 'workspace_conversation',
    schema: Schema.Schema<A>,
  ) => {
    const find = SqlSchema.findOne({
      Request: Schema.String,
      Result: payloadColumn(schema),
      execute: id => sql`SELECT payload FROM ${sql(table)} WHERE id = ${id}`,
    })
    return (id: string) =>
      find(id).pipe(
        storedData,
        orNotFound('Workspace entity does not exist'),
        Effect.map(row => row.payload),
      )
  }
  const findProjectPayload = entityPayload('workspace_project', projectSchema)
  const findCheckoutPayload = entityPayload('workspace_checkout', workspaceCheckoutSchema)
  const findTaskPayload = entityPayload('workspace_task', taskSchema)
  const findConversationPayload = entityPayload('workspace_conversation', workspaceConversationReadSchema)

  const findHighWatermark = SqlSchema.findOneOption({
    Request: Schema.Void,
    Result: highRow,
    execute: () =>
      sql`SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'workspace_execution_event'), 0) AS high`,
  })
  const latestSequence = findHighWatermark(undefined).pipe(
    Effect.map(row => Option.match(row, { onNone: () => 0, onSome: ({ high }) => high })),
  )

  const findPendingRequest = SqlSchema.findOneOption({
    Request: Schema.Struct({ taskId: Schema.String, afterSequence: Schema.Number }),
    Result: pendingRequestRow,
    execute: ({ taskId, afterSequence }) => sql`
      SELECT s.run_id AS "runId", r.task_id AS "taskId", e.sequence, e.payload
      FROM workspace_driver_request_state s
      JOIN workspace_agent_run r ON r.id = s.run_id
      LEFT JOIN workspace_execution_event e ON e.sequence = (
        SELECT MAX(p.sequence) FROM workspace_execution_event p
        WHERE p.run_id = s.run_id AND p.kind = 'driverEvent'
          AND CASE WHEN json_valid(p.payload) THEN json_extract(p.payload, '$.event.kind') = 'requestPending'
            AND json_extract(p.payload, '$.event.request.requestId') = s.request_id ELSE 0 END
      )
      WHERE s.state = 'pending' AND r.task_id = ${taskId} AND (e.sequence > ${afterSequence} OR e.sequence IS NULL)
      ORDER BY e.sequence LIMIT 1
    `,
  })

  const countPendingRequests = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: totalRow,
    execute: taskId => sql`
      SELECT COUNT(*) AS total FROM workspace_driver_request_state s JOIN workspace_agent_run r ON r.id = s.run_id
      WHERE s.state = 'pending' AND r.task_id = ${taskId}
    `,
  })

  const conversationItemRequest = Schema.Struct({
    conversationId: Schema.String,
    sequence: Schema.Number,
    highWatermark: Schema.Number,
  })

  const findConversationItemAfter = SqlSchema.findOneOption({
    Request: conversationItemRequest,
    Result: conversationItemRow,
    execute: ({ conversationId, sequence, highWatermark }) => sql`
      SELECT e.sequence, e.schema_version AS "schemaVersion", e.kind, e.run_id AS "runId", e.task_id AS "taskId",
        e.generation, e.occurred_at AS "occurredAt", e.payload, m.id AS "messageId", m.content AS "messageContent",
        m.created_at AS "messageCreatedAt", m.attachments AS "messageAttachments", m.origin AS "messageOrigin",
        m.chat_sender AS "messageChatSender", d.payload AS "messageDelegation"
      FROM workspace_execution_event e
      JOIN workspace_dispatch_intent i ON i.run_id = e.run_id
      LEFT JOIN workspace_message m ON m.run_id = e.run_id AND m.role = 'user' AND e.kind = 'runQueued'
      LEFT JOIN workspace_delegation d ON d.id = m.delegation_id
      WHERE i.conversation_id = ${conversationId} AND e.sequence > ${sequence} AND e.sequence <= ${highWatermark}
      ORDER BY e.sequence LIMIT 1
    `,
  })

  const findConversationItemAtOrBefore = SqlSchema.findOneOption({
    Request: conversationItemRequest,
    Result: conversationItemRow,
    execute: ({ conversationId, sequence, highWatermark }) => sql`
      SELECT e.sequence, e.schema_version AS "schemaVersion", e.kind, e.run_id AS "runId", e.task_id AS "taskId",
        e.generation, e.occurred_at AS "occurredAt", e.payload, m.id AS "messageId", m.content AS "messageContent",
        m.created_at AS "messageCreatedAt", m.attachments AS "messageAttachments", m.origin AS "messageOrigin",
        m.chat_sender AS "messageChatSender", d.payload AS "messageDelegation"
      FROM workspace_execution_event e
      JOIN workspace_dispatch_intent i ON i.run_id = e.run_id
      LEFT JOIN workspace_message m ON m.run_id = e.run_id AND m.role = 'user' AND e.kind = 'runQueued'
      LEFT JOIN workspace_delegation d ON d.id = m.delegation_id
      WHERE i.conversation_id = ${conversationId} AND e.sequence <= ${sequence} AND e.sequence <= ${highWatermark}
      ORDER BY e.sequence DESC LIMIT 1
    `,
  })

  const findConversation = SqlSchema.findOne({
    Request: Schema.String,
    Result: conversationRow,
    execute: conversationId =>
      sql`SELECT task_id AS "taskId", payload FROM workspace_conversation WHERE id = ${conversationId}`,
  })

  // An event row whose columns have the wrong type fails like an event that fails its schema.
  const storedEventRow = orInvalidData('Stored workspace event failed validation')

  const requireTask = Effect.fnUntraced(function* (taskId: string) {
    const row = yield* findTask(taskId).pipe(storedData, orNotFound('Task does not exist'))
    if (row.payload.id !== taskId || row.payload.projectId !== row.projectId)
      return yield* Effect.fail(safeError('invalid-data', 'Stored Task identity failed validation'))
    return row.payload
  })

  const readWorkspacePayload: WorkspaceStore['Service']['readWorkspacePayload'] = (reference, afterOffset, limit) =>
    guard(
      Effect.gen(function* () {
        yield* decodePayloadPageOptions({ reference, afterOffset, limit })
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            let value: unknown
            switch (reference.kind) {
              case 'event': {
                const row = yield* findEvent(reference.id).pipe(storedEventRow)
                if (Option.isNone(row))
                  return yield* Effect.fail(safeError('not-found', 'Workspace event does not exist'))
                value = yield* decodeStoredEvent(row.value)
                break
              }
              case 'message': {
                const row = yield* findUserMessage(reference.id).pipe(
                  orInvalidData('Stored Conversation message failed validation'),
                  orNotFound('Conversation message does not exist'),
                )
                const attachments = yield* decodeJson(promptAttachmentsSchema)(row.attachments ?? '[]')
                value = yield* Schema.decodeEffect(workspaceConversationMessageSchema)({
                  id: row.id,
                  content: row.content,
                  attachments,
                  createdAt: row.createdAt,
                }).pipe(orInvalidData('Stored Conversation message failed validation'))
                break
              }
              case 'agentSession': {
                const row = yield* findNativeSession(reference.id).pipe(
                  orInvalidData('Stored native Agent Session failed validation'),
                  orNotFound('Agent Session does not exist'),
                )
                value = yield* decodeNativeSession(row)
                break
              }
              case 'project':
                value = yield* findProjectPayload(reference.id)
                break
              case 'checkout':
                value = yield* findCheckoutPayload(reference.id)
                break
              case 'task':
                value = yield* findTaskPayload(reference.id)
                break
              case 'conversation':
                value = yield* findConversationPayload(reference.id)
                break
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
        yield* decodeEventPageOptions({ afterSequence, limit, throughSequence })
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const latest = yield* latestSequence
            if (throughSequence !== undefined && throughSequence > latest)
              return yield* Effect.fail(safeError('invalid-data', 'Event high watermark is invalid'))
            const highWatermark = throughSequence ?? latest
            const events: Array<WorkspaceExecutionEvent> = []
            let cursor = afterSequence
            let encodedBytes = 1024
            for (let index = 0; index < limit && cursor < highWatermark; index += 1) {
              const row = yield* findEvent(cursor + 1).pipe(storedEventRow)
              // Purges remove the event and its identities. A missing allocated sequence still occupies a feed slot.
              const event: WorkspaceExecutionEvent = Option.isSome(row)
                ? summarize(yield* decodeStoredEvent(row.value), 'event', String(row.value.sequence))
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
            const total = yield* countNativeSessions(taskId)
            const rows = yield* findNativeSessions({ taskId, afterId, limit: limit + 1 }).pipe(
              orInvalidData('Stored native Agent Session failed validation'),
            )
            const items = []
            let bytes = 1024
            for (const row of rows.slice(0, limit)) {
              const item = summarize(yield* decodeNativeSession(row), 'agentSession', row.id)
              const size = Buffer.byteLength(encode(item), 'utf8') + 1
              if (bytes + size > WORKSPACE_STORE_READ_BYTE_CAPACITY) break
              items.push(item)
              bytes += size
            }
            const truncated = rows.length > items.length
            return {
              items,
              total: Option.match(total, { onNone: () => 0, onSome: row => row.total }),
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
        yield* decodePendingRequestPageOptions({ afterSequence, limit })
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* requireTask(taskId)
            let next = yield* findPendingRequest({ taskId, afterSequence })
            const totalRow = yield* countPendingRequests(taskId)
            const total = Option.match(totalRow, { onNone: () => 0, onSome: row => row.total })
            const items: Array<WorkspacePendingRuntimeRequest> = []
            let cursor = afterSequence
            let hasMore = false
            let bytes = 512
            for (let index = 0; index < limit && Option.isSome(next); index += 1) {
              const row = next.value
              // A pending request without its requestPending event has no payload to read.
              if (row.payload === null)
                return yield* Effect.fail(safeError('invalid-data', 'Stored workspace data failed validation'))
              const data = yield* decodeJson(driverEventPayload)(row.payload)
              const request = yield* Schema.decodeEffect(agentDriverEventSchema)(data.event).pipe(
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
              if (request.runId !== row.runId)
                return yield* Effect.fail(
                  safeError('invalid-data', 'Stored pending request membership failed validation'),
                )
              const storedItem = yield* Schema.decodeEffect(workspacePendingRuntimeRequestSchema)({
                runId: row.runId,
                taskId: row.taskId,
                sequence: row.sequence ?? 0,
                request,
              }).pipe(orInvalidData('Stored pending request failed validation'))
              const eventRow = yield* findEvent(storedItem.sequence).pipe(storedEventRow)
              if (Option.isNone(eventRow))
                return yield* Effect.fail(safeError('invalid-data', 'Stored pending request event is missing'))
              const sourceEvent = yield* decodeStoredEvent(eventRow.value)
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
              const following = yield* findPendingRequest({ taskId, afterSequence: cursor })
              if (index + 1 >= limit || Option.isNone(following)) {
                hasMore = Option.isSome(following)
                break
              }
              next = following
            }
            return yield* Schema.decodeEffect(workspacePendingRuntimeRequestPageSchema)({
              items,
              total,
              nextAfterSequence: hasMore ? cursor : null,
              hasMore,
            }).pipe(orInvalidData('Pending request page failed validation'))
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
        yield* decodeConversationPageOptions({ afterSequence, limit, throughSequence, ...paging })
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const stored = yield* findConversation(conversationId).pipe(
              storedData,
              orNotFound('Conversation does not exist'),
            )
            if (stored.payload.id !== conversationId || stored.payload.taskId !== stored.taskId)
              return yield* Effect.fail(safeError('invalid-data', 'Stored Conversation membership failed validation'))
            const latest = yield* latestSequence
            if (throughSequence !== undefined && throughSequence > latest)
              return yield* Effect.fail(safeError('invalid-data', 'Conversation high watermark is invalid'))
            const highWatermark = throughSequence ?? latest
            const items: Array<WorkspaceConversationPageItem> = []
            let hasMore = false
            let bytes = 1024
            if (paging?.direction === 'backward') {
              let beforeSequence = paging.beforeSequence ?? highWatermark
              for (let index = 0; index < limit; index += 1) {
                if (beforeSequence < 1) break
                const row = yield* findConversationItemAtOrBefore({
                  conversationId,
                  sequence: beforeSequence,
                  highWatermark,
                }).pipe(storedEventRow)
                if (Option.isNone(row)) break
                const item = yield* decodeConversationItem(row.value)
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
                beforeSequence = item.event.sequence - 1
              }
              const lastItem = items.at(-1)
              const nextBeforeSequence = lastItem === undefined ? null : lastItem.event.sequence - 1
              if (!hasMore && nextBeforeSequence !== null && nextBeforeSequence > 0) {
                const more =
                  yield* sql`SELECT 1 AS found FROM workspace_execution_event e JOIN workspace_dispatch_intent i ON i.run_id = e.run_id WHERE i.conversation_id = ${conversationId} AND e.sequence <= ${nextBeforeSequence} AND e.sequence <= ${highWatermark} LIMIT 1`
                hasMore = more.length > 0
              }
              items.reverse()
              return yield* Schema.decodeEffect(workspaceConversationPageSchema)({
                items,
                highWatermark,
                nextAfterSequence: null,
                nextBeforeSequence: hasMore ? nextBeforeSequence : null,
                hasMore,
              }).pipe(orInvalidData('Conversation page failed validation'))
            }

            let cursor = afterSequence
            for (let index = 0; index < limit; index += 1) {
              const row = yield* findConversationItemAfter({ conversationId, sequence: cursor, highWatermark }).pipe(
                storedEventRow,
              )
              if (Option.isNone(row)) break
              const item = yield* decodeConversationItem(row.value)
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
              cursor = item.event.sequence
            }
            if (!hasMore && cursor < highWatermark) {
              const more =
                yield* sql`SELECT 1 AS found FROM workspace_execution_event e JOIN workspace_dispatch_intent i ON i.run_id = e.run_id WHERE i.conversation_id = ${conversationId} AND e.sequence > ${cursor} AND e.sequence <= ${highWatermark} LIMIT 1`
              hasMore = more.length > 0
            }
            return yield* Schema.decodeEffect(workspaceConversationPageSchema)({
              items,
              highWatermark,
              nextAfterSequence: hasMore ? cursor : null,
              hasMore,
            }).pipe(orInvalidData('Conversation page failed validation'))
          }),
        )
      }),
    )

  return { readWorkspacePayload, pageEvents, listNativeAgentSessions, listPendingRuntimeRequests, readConversationPage }
}

export type ConversationReads = ReturnType<typeof makeConversationReads>
