import * as Schema from 'effect/Schema'

import { directorApprovalSchema, directorProposalIdSchema } from './director-message.js'
import { agentAccessModeSchema, agentConfigValuesSchema, agentRunStatusSchema } from './execution.js'
import { agentRunIdSchema, conversationIdSchema, projectIdSchema, taskIdSchema } from './workspace.js'

export const DIRECTOR_MESSAGE_MAX_CHARS = 4_000
export const DIRECTOR_REASON_MAX_CHARS = 600
export const DIRECTOR_LESSON_MAX_CHARS = 500
export const DIRECTOR_LESSONS_MAX = 100
export const DIRECTOR_PROPOSALS_PAGE_MAX = 100
export const DIRECTOR_CHATS_MAX = 200

const text = Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1))
const timestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/),
)
const messageText = text.check(Schema.isMaxLength(DIRECTOR_MESSAGE_MAX_CHARS))
const reasonText = text.check(Schema.isMaxLength(DIRECTOR_REASON_MAX_CHARS))
const count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))

/** `off` stops automatic checks only: the chat with Director and a manual check still work. */
export const directorModeSchema = Schema.Literals(['off', 'learning', 'autonomous'])
export type DirectorMode = Schema.Schema.Type<typeof directorModeSchema>

export const directorAgentSchema = Schema.Struct({
  driverId: text,
  connectionId: text,
  modelId: Schema.NullOr(Schema.String),
  modeId: Schema.NullOr(Schema.String),
  configValues: Schema.optional(agentConfigValuesSchema),
})
export type DirectorAgent = Schema.Schema.Type<typeof directorAgentSchema>

export const directorSettingsSchema = Schema.Struct({
  mode: directorModeSchema,
  /** Director looks at no chat outside these Projects. */
  projectIds: Schema.Array(projectIdSchema),
  /** Null until the user picks one. */
  agent: Schema.NullOr(directorAgentSchema),
})
export type DirectorSettings = Schema.Schema.Type<typeof directorSettingsSchema>
export const DEFAULT_DIRECTOR_SETTINGS: DirectorSettings = { mode: 'off', projectIds: [], agent: null }

export const directorLessonIdSchema = text.pipe(Schema.brand('DirectorLessonId'))
export type DirectorLessonId = Schema.Schema.Type<typeof directorLessonIdSchema>

export const directorLessonScopeSchema = Schema.Union([
  Schema.TaggedStruct('everywhere', {}),
  Schema.TaggedStruct('project', { projectId: projectIdSchema }),
  Schema.TaggedStruct('chat', { taskId: taskIdSchema }),
])
export type DirectorLessonScope = Schema.Schema.Type<typeof directorLessonScopeSchema>

export const directorLessonSchema = Schema.Struct({
  id: directorLessonIdSchema,
  text: text.check(Schema.isMaxLength(DIRECTOR_LESSON_MAX_CHARS)),
  scope: directorLessonScopeSchema,
  paused: Schema.Boolean,
  /** The correction that taught it. */
  proposalId: Schema.optional(directorProposalIdSchema),
  createdAt: timestamp,
  updatedAt: timestamp,
})
export type DirectorLesson = Schema.Schema.Type<typeof directorLessonSchema>

export const directorOutcomeSchema = Schema.Literals(['message', 'retry', 'needsUser', 'finished', 'skipped'])
export type DirectorOutcome = Schema.Schema.Type<typeof directorOutcomeSchema>

/**
 * `expired` is never stored: a read reports it for a waiting proposal whose chat moved on.
 * `noted` asks nothing of the user.
 */
export const directorProposalStatusSchema = Schema.Literals(['waiting', 'sent', 'dismissed', 'noted', 'expired'])
export type DirectorProposalStatus = Schema.Schema.Type<typeof directorProposalStatusSchema>

export const directorProposalSchema = Schema.Struct({
  id: directorProposalIdSchema,
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  /** A newer Run makes the proposal stale. */
  afterRunId: agentRunIdSchema,
  outcome: directorOutcomeSchema,
  reason: reasonText,
  /** Director's draft; `sentMessage` holds the text that left, edited or not. */
  message: Schema.NullOr(messageText),
  sentMessage: Schema.NullOr(messageText),
  status: directorProposalStatusSchema,
  approvedBy: Schema.NullOr(directorApprovalSchema),
  createdAt: timestamp,
  settledAt: Schema.NullOr(timestamp),
})
export type DirectorProposal = Schema.Schema.Type<typeof directorProposalSchema>

export const directorProposalViewSchema = Schema.Struct({
  ...directorProposalSchema.fields,
  projectId: projectIdSchema,
  chatTitle: Schema.String,
})
export type DirectorProposalView = Schema.Schema.Type<typeof directorProposalViewSchema>

export const createDirectorProposalCommandSchema = Schema.Struct({
  id: directorProposalIdSchema,
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  afterRunId: agentRunIdSchema,
  outcome: directorOutcomeSchema,
  reason: reasonText,
  message: Schema.NullOr(messageText),
  createdAt: timestamp,
}).check(Schema.makeFilter(command => (command.outcome === 'message') === (command.message !== null)))
export type CreateDirectorProposalCommand = Schema.Schema.Type<typeof createDirectorProposalCommandSchema>

export const approveDirectorProposalCommandSchema = Schema.Struct({
  proposalId: directorProposalIdSchema,
  approvedBy: directorApprovalSchema,
  message: messageText,
  approvedAt: timestamp,
})
export type ApproveDirectorProposalCommand = Schema.Schema.Type<typeof approveDirectorProposalCommandSchema>

export const dismissDirectorProposalCommandSchema = Schema.Struct({
  proposalId: directorProposalIdSchema,
  dismissedAt: timestamp,
})
export type DismissDirectorProposalCommand = Schema.Schema.Type<typeof dismissDirectorProposalCommandSchema>

export const directorProposalQuerySchema = Schema.Struct({
  waitingOnly: Schema.Boolean,
  limit: count.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(DIRECTOR_PROPOSALS_PAGE_MAX)),
})
export type DirectorProposalQuery = Schema.Schema.Type<typeof directorProposalQuerySchema>

export const directorChatQuerySchema = Schema.Struct({
  projectIds: Schema.Array(projectIdSchema),
  stoppedAfter: timestamp,
})
export type DirectorChatQuery = Schema.Schema.Type<typeof directorChatQuerySchema>

/** Facts about one chat, read together so the rules that pick a stopped chat stay pure. */
export const directorChatFactsSchema = Schema.Struct({
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  projectId: projectIdSchema,
  title: Schema.String,
  runId: agentRunIdSchema,
  runStatus: agentRunStatusSchema,
  stoppedAt: timestamp,
  accessMode: agentAccessModeSchema,
  /** The user asked the last Run to stop, however it ended. */
  stoppedByUser: Schema.Boolean,
  pendingRequest: Schema.Boolean,
  queued: Schema.Boolean,
  activeDelegation: Schema.Boolean,
  /** A proposal already covers this Run. */
  handled: Schema.Boolean,
  /** Director messages since the user last wrote in the chat. */
  directorMessages: count,
})
export type DirectorChatFacts = Schema.Schema.Type<typeof directorChatFactsSchema>
