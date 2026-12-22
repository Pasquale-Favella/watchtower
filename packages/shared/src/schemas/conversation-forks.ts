import * as Schema from 'effect/Schema'

import { agentAccessModeSchema, agentConfigValuesSchema } from './execution.js'
import {
  agentRunIdSchema,
  conversationIdSchema,
  projectIdSchema,
  taskIdSchema,
  workspaceCheckoutIdSchema,
} from './workspace.js'

/** Same bound as a context handoff (ADR 0042). */
export const CONVERSATION_FORK_CONTEXT_MAX_CHARS = 131072
export const CONVERSATION_FORK_LINKS_LIMIT = 50

const text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512))
const commandId = Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(128))
const sequence = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))

/** The new chat holds the history through this Run's last event. */
export const forkConversationRequestSchema = Schema.Struct({
  commandId,
  sourceTaskId: taskIdSchema,
  sourceConversationId: conversationIdSchema,
  throughRunId: agentRunIdSchema,
})
export type ForkConversationRequest = Schema.Schema.Type<typeof forkConversationRequestSchema>

/** Copied from the source turn. */
export const conversationForkAgentSchema = Schema.Struct({
  checkoutId: workspaceCheckoutIdSchema,
  driverId: text,
  connectionId: text,
  modelId: Schema.optional(Schema.NullOr(Schema.String)),
  modeId: Schema.optional(Schema.NullOr(Schema.String)),
  configValues: Schema.optional(agentConfigValuesSchema),
  accessMode: Schema.optional(agentAccessModeSchema),
})
export type ConversationForkAgent = Schema.Schema.Type<typeof conversationForkAgentSchema>

/** A stored format: add optional fields only. */
export const conversationForkSchema = Schema.Struct({
  id: text,
  sourceTaskId: taskIdSchema,
  sourceConversationId: conversationIdSchema,
  sourceRunId: agentRunIdSchema,
  /** The last source event the seeded transcript covers. */
  sourceHighWatermark: sequence,
  sourceTitle: Schema.String,
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  projectId: projectIdSchema,
  title: text,
  agent: conversationForkAgentSchema,
  contextTruncated: Schema.Boolean,
  createdAt: Schema.String,
})
export type ConversationFork = Schema.Schema.Type<typeof conversationForkSchema>

/** Written in one transaction. */
export const createConversationForkCommandSchema = Schema.Struct({
  commandId,
  fork: conversationForkSchema,
  context: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(CONVERSATION_FORK_CONTEXT_MAX_CHARS)),
})
export type CreateConversationForkCommand = Schema.Schema.Type<typeof createConversationForkCommandSchema>

export const conversationForkLinksSchema = Schema.Struct({
  origin: Schema.NullOr(conversationForkSchema),
  forks: Schema.Array(conversationForkSchema),
})
export type ConversationForkLinks = Schema.Schema.Type<typeof conversationForkLinksSchema>

export const conversationForkContextSchema = Schema.Struct({
  fork: conversationForkSchema,
  context: Schema.String,
})
export type ConversationForkContext = Schema.Schema.Type<typeof conversationForkContextSchema>

export class ConversationForkError extends Schema.TaggedError<ConversationForkError>()('ConversationForkError', {
  code: Schema.Literals([
    'not-found',
    'not-finished', // the chosen turn is still running
    'unsupported', // side chats and the Coach chat are not forked
    'unavailable',
    'context-unavailable', // the source history could not be read
    'conflict',
  ]),
  message: Schema.String,
}) {}
