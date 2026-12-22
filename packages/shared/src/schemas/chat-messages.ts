import * as Schema from 'effect/Schema'

import { delegationIdSchema } from './delegation.js'
import { agentRunIdSchema, conversationIdSchema, taskIdSchema } from './workspace.js'

export const CHAT_MESSAGE_MAX_CHARS = 32 * 1024
/**
 * Hops one chain of chat messages may take, so two agents answering each other stop instead of
 * running forever.
 */
export const CHAT_MESSAGE_MAX_HOPS = 4
export const CHAT_WAIT_DEFAULT_MS = 30_000
export const CHAT_WAIT_MAX_MS = 45_000
export const CHAT_READ_MESSAGE_MAX_CHARS = 4_000
export const CHAT_TITLE_MAX_CHARS = 80
/** Each opened chat can open its own, so this bounds the fan-out of one turn. */
export const CHAT_OPEN_MAX_PER_RUN = 4
/** A chat the user started opens at depth 1; one at the limit opens none. */
export const CHAT_OPEN_MAX_DEPTH = 2

const hop = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(CHAT_MESSAGE_MAX_HOPS),
)

/** `from` is the side that sent it (ADR 0054). */
export const chatMessageDelegationSchema = Schema.Struct({
  id: delegationIdSchema,
  from: Schema.Literals(['delegate', 'parent']),
})
export type ChatMessageDelegation = Schema.Schema.Type<typeof chatMessageDelegationSchema>

/** Recorded on the receiving chat's user message; never read from tool input. */
export const chatMessageSenderSchema = Schema.Struct({
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  runId: agentRunIdSchema,
  title: Schema.String.check(Schema.isMaxLength(200)),
  hop,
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

export const chatDeliverySchema = Schema.Literals(['started', 'queued', 'held', 'steered'])
export type ChatDelivery = Schema.Schema.Type<typeof chatDeliverySchema>

/** Derived from Runs, never a native status. */
export const chatActivitySchema = Schema.Literals(['idle', 'running', 'waiting', 'queued'])
export type ChatActivity = Schema.Schema.Type<typeof chatActivitySchema>

const openingDepth = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(CHAT_OPEN_MAX_DEPTH),
)

export const chatOpenerSchema = Schema.Struct({
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  runId: agentRunIdSchema,
  /** 1 when the user started the opener; otherwise the opener's own depth plus one. */
  depth: openingDepth,
})
export type ChatOpener = Schema.Schema.Type<typeof chatOpenerSchema>

export const openedChatSchema = Schema.Struct({
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  runId: agentRunIdSchema,
  title: Schema.String,
  createdAt: Schema.String,
})
export type OpenedChat = Schema.Schema.Type<typeof openedChatSchema>

export const OPENED_CHATS_LISTED_MAX = 20
