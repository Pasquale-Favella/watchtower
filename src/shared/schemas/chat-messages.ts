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
