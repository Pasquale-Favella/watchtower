import * as Schema from 'effect/Schema'

import { directorProposalSchema } from './director.js'
import { agentRequestSchema } from './execution.js'
import { conversationIdSchema, projectIdSchema, taskIdSchema } from './workspace.js'

export const ORB_ATTENTION_MAX = 20
export const ORB_WORKING_MAX = 20
export const ORB_ENDED_MAX = 50

const count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))

/**
 * `waiting` and `alert` need the user; the rest is what the chat is doing or did last. `idle` is a
 * chat that was asked for by id and did none of it.
 */
export const chatActivityStateSchema = Schema.Literals(['waiting', 'alert', 'working', 'failed', 'finished', 'idle'])

export const orbChatSchema = Schema.Struct({
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  projectId: projectIdSchema,
  /** Null for a chat that belongs to no Project. */
  projectName: Schema.NullOr(Schema.String),
  title: Schema.String,
  /** When the chat reached this state. */
  since: Schema.String,
})
export type OrbChat = Schema.Schema.Type<typeof orbChatSchema>

export const chatActivitySchema = Schema.Struct({ ...orbChatSchema.fields, state: chatActivityStateSchema })
export type ChatActivity = Schema.Schema.Type<typeof chatActivitySchema>

export const chatActivityQuerySchema = Schema.Struct({
  /** Chats whose last Run ended before this are left out. */
  endedAfter: Schema.String,
  /** Listed whatever they are doing. */
  taskIds: Schema.Array(taskIdSchema),
})
export type ChatActivityQuery = Schema.Schema.Type<typeof chatActivityQuerySchema>

export const orbAttentionSchema = Schema.Union([
  Schema.TaggedStruct('Request', {
    ...orbChatSchema.fields,
    kind: Schema.Literals(['approval', 'question']),
    text: Schema.String,
    /** Null when the panel cannot show all of it: the user then answers in the chat. */
    request: Schema.NullOr(agentRequestSchema),
  }),
  /** A Run whose delivery is uncertain or that needs recovery. */
  Schema.TaggedStruct('Alert', orbChatSchema.fields),
  Schema.TaggedStruct('Proposal', {
    ...orbChatSchema.fields,
    proposalId: directorProposalSchema.fields.id,
    outcome: directorProposalSchema.fields.outcome,
    reason: directorProposalSchema.fields.reason,
    excerpt: directorProposalSchema.fields.excerpt,
    message: directorProposalSchema.fields.message,
  }),
])
export type OrbAttention = Schema.Schema.Type<typeof orbAttentionSchema>

export const orbEndedSchema = Schema.Struct({ failed: Schema.Boolean, since: Schema.String })
export type OrbEnded = Schema.Schema.Type<typeof orbEndedSchema>

/** All the orb itself needs, so its window holds no chat text. */
export const orbSummarySchema = Schema.Struct({
  approvals: count,
  questions: count,
  alerts: count,
  proposals: count,
  working: count,
  /** Each window counts only the ones that ended while the user was away. */
  ended: Schema.Array(orbEndedSchema),
})
export type OrbSummary = Schema.Schema.Type<typeof orbSummarySchema>

export const orbChatsSchema = Schema.Struct({
  summary: orbSummarySchema,
  /** Most urgent first. */
  attention: Schema.Array(orbAttentionSchema),
  working: Schema.Array(orbChatSchema),
  failed: Schema.Array(orbChatSchema),
})
export type OrbChats = Schema.Schema.Type<typeof orbChatsSchema>

export const EMPTY_ORB_CHATS: OrbChats = {
  summary: { approvals: 0, questions: 0, alerts: 0, proposals: 0, working: 0, ended: [] },
  attention: [],
  working: [],
  failed: [],
}
