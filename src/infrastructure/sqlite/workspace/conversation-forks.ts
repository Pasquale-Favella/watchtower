import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { matchesReceipt, receiptFingerprint, type Receipts } from '@/infrastructure/sqlite/workspace/receipts.js'
import {
  decodeInput,
  decodeJson,
  encode,
  payloadColumn,
  safeError,
  storedData,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import {
  CONVERSATION_FORK_LINKS_LIMIT,
  type ConversationFork,
  type ConversationForkContext,
  type ConversationForkLinks,
  conversationForkSchema,
  type CreateConversationForkCommand,
  createConversationForkCommandSchema,
} from '@/shared/schemas/conversation-forks.js'
import type { ConversationId } from '@/shared/schemas/workspace.js'

const decodeCreateConversationFork = decodeInput(createConversationForkCommandSchema, 'Chat fork data is invalid')

const forkRow = payloadColumn(conversationForkSchema)
const forkContextRow = Schema.Struct({ payload: Schema.fromJsonString(conversationForkSchema), context: Schema.String })
const sourceConversationRow = Schema.Struct({ projectId: Schema.String })

/** Forked chats (ADR 0056): a normal Task and Conversation linked to the chat and turn they were forked from. */
export function makeConversationForks(ctx: WorkspaceStoreContext, deps: Pick<Receipts, 'lookupReceipt'>) {
  const { sql, guard } = ctx
  const { lookupReceipt } = deps

  const findSourceConversation = SqlSchema.findOneOption({
    Request: Schema.Struct({ taskId: Schema.String, conversationId: Schema.String }),
    Result: sourceConversationRow,
    execute: ({ taskId, conversationId }) => sql`
      SELECT t.project_id AS "projectId"
      FROM workspace_conversation c JOIN workspace_task t ON t.id = c.task_id
      WHERE c.id = ${conversationId} AND t.id = ${taskId}
    `,
  })

  const findOrigin = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: forkRow,
    execute: conversationId =>
      sql`SELECT payload FROM workspace_conversation_fork WHERE conversation_id = ${conversationId}`,
  })

  const findForks = SqlSchema.findAll({
    Request: Schema.String,
    Result: forkRow,
    execute: conversationId => sql`
      SELECT payload FROM workspace_conversation_fork
      WHERE source_conversation_id = ${conversationId}
      ORDER BY created_at DESC, id DESC
      LIMIT ${CONVERSATION_FORK_LINKS_LIMIT}
    `,
  })

  const findContext = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: forkContextRow,
    execute: conversationId =>
      sql`SELECT payload, context FROM workspace_conversation_fork WHERE conversation_id = ${conversationId}`,
  })

  /** Creates the forked Task, its Conversation and the fork record in one transaction, idempotent on commandId. */
  const createConversationFork = (command: CreateConversationForkCommand) =>
    guard(
      Effect.gen(function* () {
        yield* decodeCreateConversationFork(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { key, prior } = yield* lookupReceipt(command.commandId)
            if (prior[0]) {
              if (!matchesReceipt(prior[0].fingerprint, 'createConversationFork', command))
                return yield* safeError('command-conflict', 'Command ID was already used with different input')
              return yield* decodeJson(conversationForkSchema)(prior[0].payload)
            }
            const { fork } = command
            const source = yield* findSourceConversation({
              taskId: fork.sourceTaskId,
              conversationId: fork.sourceConversationId,
            }).pipe(storedData)
            if (Option.isNone(source)) return yield* safeError('not-found', 'Source chat was not found')
            if (source.value.projectId !== fork.projectId)
              return yield* safeError('membership-conflict', 'A fork stays in its source chat Project')
            const task = {
              id: fork.taskId,
              projectId: fork.projectId,
              title: fork.title,
              description: 'Forked from another chat.',
              createdAt: fork.createdAt,
            }
            yield* sql`INSERT INTO workspace_task (id, project_id, archived, side_chat, payload) VALUES (${task.id}, ${task.projectId}, 0, 0, ${encode({ ...task, status: 'open', updatedAt: task.createdAt })})`
            yield* sql`INSERT INTO workspace_conversation (id, task_id, payload) VALUES (${fork.conversationId}, ${fork.taskId}, ${encode({ id: fork.conversationId, taskId: fork.taskId, createdAt: fork.createdAt, inheritedCheckoutId: fork.agent.checkoutId })})`
            yield* sql`INSERT INTO workspace_conversation_fork (id, source_task_id, source_conversation_id, source_run_id, task_id, conversation_id, context, payload, created_at) VALUES (${fork.id}, ${fork.sourceTaskId}, ${fork.sourceConversationId}, ${fork.sourceRunId}, ${fork.taskId}, ${fork.conversationId}, ${command.context}, ${encode(fork)}, ${fork.createdAt})`
            // The receipt names its command, as every receipt does, so a retry finds it by command ID.
            yield* sql`INSERT INTO workspace_command_receipt (command_id, fingerprint, payload) VALUES (${key}, ${receiptFingerprint('createConversationFork', command)}, ${encode({ ...fork, commandId: command.commandId })})`
            const created: ConversationFork = fork
            return created
          }),
        )
      }),
    )

  /** Where a Conversation was forked from, and the chats forked from it, newest first. */
  const readConversationForks = (conversationId: ConversationId) =>
    guard(
      Effect.gen(function* () {
        const origin = yield* findOrigin(conversationId).pipe(storedData)
        const forks = yield* findForks(conversationId).pipe(storedData)
        const links: ConversationForkLinks = {
          origin: Option.isSome(origin) ? origin.value.payload : null,
          forks: forks.map(row => row.payload),
        }
        return links
      }),
    )

  /** The seeded transcript of a forked Conversation, or null for a Conversation that was not forked. */
  const readConversationForkContext = (conversationId: ConversationId) =>
    guard(
      Effect.gen(function* () {
        const row = yield* findContext(conversationId).pipe(storedData)
        const context: ConversationForkContext | null = Option.isSome(row)
          ? { fork: row.value.payload, context: row.value.context }
          : null
        return context
      }),
    )

  return { createConversationFork, readConversationForks, readConversationForkContext }
}

export type ConversationForks = ReturnType<typeof makeConversationForks>
