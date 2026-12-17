import * as Schema from 'effect/Schema'

import { delegationIdSchema } from '@/shared/schemas/delegation.js'
import { agentRunIdSchema, conversationIdSchema, taskIdSchema } from '@/shared/schemas/workspace.js'

/** Longest message one chat's agent can send to another. */
export const CHAT_MESSAGE_MAX_CHARS = 32 * 1024
/**
 * Chat messages a run may pass on in one chain: a run started by a chat message at hop n can only send at hop n + 1.
 * Two agents answering each other therefore stop after a bounded exchange instead of running forever.
 */
export const CHAT_MESSAGE_MAX_HOPS = 4
export const CHAT_WAIT_DEFAULT_MS = 30_000
export const CHAT_WAIT_MAX_MS = 45_000
/** Text of one message returned by the reading tools. */
export const CHAT_READ_MESSAGE_MAX_CHARS = 4_000
/** Longest title an agent gives a chat it opens. */
export const CHAT_TITLE_MAX_CHARS = 80
/** Chats one Run may open. Each opened chat can open its own, so this bounds the fan-out of one turn. */
export const CHAT_OPEN_MAX_PER_RUN = 4
/**
 * How deep a chain of opened chats may go: a chat the user started opens at depth 1, a chat it opened opens at depth 2,
 * and one at the limit opens none. With the per-Run cap this bounds what one user turn can start.
 */
export const CHAT_OPEN_MAX_DEPTH = 2

const hop = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(CHAT_MESSAGE_MAX_HOPS),
)

/**
 * A message between a Delegation's parent chat and its Delegated Task (ADR 0054). `from` names the side that sent it:
 * the delegate reporting back, or the parent answering or steering its delegate.
 */
export const chatMessageDelegationSchema = Schema.Struct({
  id: delegationIdSchema,
  from: Schema.Literals(['delegate', 'parent']),
})
export type ChatMessageDelegation = Schema.Schema.Type<typeof chatMessageDelegationSchema>

/** The chat whose agent sent a message. Recorded on the receiving chat's user message, never read from tool input. */
export const chatMessageSenderSchema = Schema.Struct({
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  runId: agentRunIdSchema,
  title: Schema.String.check(Schema.isMaxLength(200)),
  hop,
  /** Present when the message travels between a parent chat and its Delegated Task. */
  delegation: Schema.optional(chatMessageDelegationSchema),
})
export type ChatMessageSender = Schema.Schema.Type<typeof chatMessageSenderSchema>

export const chatMessageErrorCodeSchema = Schema.Literals([
  'not-found',
  'invalid-request',
  'caller-not-active',
  'access-escalation-denied',
  'hop-limit',
  'conflict',
  'unavailable',
  'project-unavailable',
  'connection-unavailable',
  'model-unavailable',
  'effort-unavailable',
  'open-limit',
])
export type ChatMessageErrorCode = Schema.Schema.Type<typeof chatMessageErrorCodeSchema>

export class ChatMessageError extends Schema.TaggedError<ChatMessageError>()('ChatMessageError', {
  code: chatMessageErrorCodeSchema,
  message: Schema.String,
}) {}

/** How a sent message reached the target chat. */
export const chatDeliverySchema = Schema.Literals(['started', 'queued', 'held', 'steered'])
export type ChatDelivery = Schema.Schema.Type<typeof chatDeliverySchema>

/** A chat as another chat's agent sees it. Derived from its Runs, never a native status. */
export const chatActivitySchema = Schema.Literals(['idle', 'running', 'waiting', 'queued'])
export type ChatActivity = Schema.Schema.Type<typeof chatActivitySchema>

const openingDepth = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(CHAT_OPEN_MAX_DEPTH),
)

/** The Run that opened a chat with `chat_open`, recorded when the chat is created. */
export const chatOpenerSchema = Schema.Struct({
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  runId: agentRunIdSchema,
  /** 1 when the opener is a chat the user started; one more than the opener's own depth otherwise. */
  depth: openingDepth,
})
export type ChatOpener = Schema.Schema.Type<typeof chatOpenerSchema>

/** A chat another chat opened, as the opener's detail lists it. */
export const openedChatSchema = Schema.Struct({
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  /** The opener's Run that opened it. */
  runId: agentRunIdSchema,
  title: Schema.String,
  createdAt: Schema.String,
})
export type OpenedChat = Schema.Schema.Type<typeof openedChatSchema>

/** Opened chats listed on the opener's detail, newest first. */
export const OPENED_CHATS_LISTED_MAX = 20
