import * as Schema from 'effect/Schema'

import { directorApprovalSchema, directorProposalIdSchema } from './director-message.js'
import { agentAccessModeSchema, agentChoiceSchema, agentRunStatusSchema } from './execution.js'
import { intervalMinutesSchema, saveScheduleCommandSchema, scheduleIdSchema, scheduleRunSchema } from './schedule.js'
import { agentRunIdSchema, conversationIdSchema, projectIdSchema, taskIdSchema } from './workspace.js'

export const DIRECTOR_MESSAGE_MAX_CHARS = 4_000
export const DIRECTOR_REASON_MAX_CHARS = 600
export const DIRECTOR_EXCERPT_MAX_CHARS = 600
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
const excerptText = text.check(Schema.isMaxLength(DIRECTOR_EXCERPT_MAX_CHARS))
const count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))

/** `off` stops automatic checks only: the chat with Director and a manual check still work. */
export const directorModeSchema = Schema.Literals(['off', 'learning', 'autonomous'])
export type DirectorMode = Schema.Schema.Type<typeof directorModeSchema>

/** Messages Director may send to a chat by itself before the user takes part in it again. */
export const DIRECTOR_MESSAGES_IN_A_ROW = 3
export const DIRECTOR_INSTRUCTIONS_MAX_CHARS = 2_000
export const DIRECTOR_DEFAULT_IDLE_MINUTES = 3
export const DIRECTOR_DEFAULT_CHECK_MINUTES = 30
export const DIRECTOR_DEFAULT_INSTRUCTIONS =
  'Keep chats moving on work I already asked for. Leave deploys, releases, merges, pushes to shared branches, deletions, payments, messages to other people and wider permissions to me.'

export const directorSettingsSchema = Schema.Struct({
  mode: directorModeSchema,
  /** Director looks at no chat outside these Projects. */
  projectIds: Schema.Array(projectIdSchema),
  /** Null until the user picks one. */
  agent: Schema.NullOr(agentChoiceSchema),
  checkEveryMinutes: intervalMinutesSchema,
  idleMinutes: count.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(24 * 60)),
  instructions: text.check(Schema.isMaxLength(DIRECTOR_INSTRUCTIONS_MAX_CHARS)),
})
export type DirectorSettings = Schema.Schema.Type<typeof directorSettingsSchema>
export const DEFAULT_DIRECTOR_SETTINGS: DirectorSettings = {
  mode: 'off',
  projectIds: [],
  agent: null,
  checkEveryMinutes: DIRECTOR_DEFAULT_CHECK_MINUTES,
  idleMinutes: DIRECTOR_DEFAULT_IDLE_MINUTES,
  instructions: DIRECTOR_DEFAULT_INSTRUCTIONS,
}

export const DIRECTOR_CHECK_SCHEDULE_ID = scheduleIdSchema.make('director-check')

/** Saved together, so the timer never disagrees with the settings. */
export const saveDirectorSettingsCommandSchema = Schema.Struct({
  settings: directorSettingsSchema,
  schedule: saveScheduleCommandSchema,
})
export type SaveDirectorSettingsCommand = Schema.Schema.Type<typeof saveDirectorSettingsCommandSchema>

export const directorLessonIdSchema = text.pipe(Schema.brand('DirectorLessonId'))
export type DirectorLessonId = Schema.Schema.Type<typeof directorLessonIdSchema>

export const directorLessonScopeSchema = Schema.Union([
  Schema.TaggedStruct('everywhere', {}),
  Schema.TaggedStruct('project', { projectId: projectIdSchema }),
  Schema.TaggedStruct('chat', { taskId: taskIdSchema }),
])
export type DirectorLessonScope = Schema.Schema.Type<typeof directorLessonScopeSchema>

export function lessonScopeCovers(wide: DirectorLessonScope, narrow: DirectorLessonScope): boolean {
  if (wide._tag === 'everywhere') return true
  if (wide._tag === 'project') return narrow._tag === 'project' && wide.projectId === narrow.projectId
  return narrow._tag === 'chat' && wide.taskId === narrow.taskId
}

export const directorLessonSchema = Schema.Struct({
  id: directorLessonIdSchema,
  text: text.check(Schema.isMaxLength(DIRECTOR_LESSON_MAX_CHARS)),
  scope: directorLessonScopeSchema,
  paused: Schema.Boolean,
  /** The correction that taught it. */
  proposalId: Schema.optional(directorProposalIdSchema),
  /** Director's own Run, when it saved the lesson from its chat. */
  directorRunId: Schema.optional(agentRunIdSchema),
  createdAt: timestamp,
  updatedAt: timestamp,
})
export type DirectorLesson = Schema.Schema.Type<typeof directorLessonSchema>

export const directorLessonViewSchema = Schema.Struct({
  ...directorLessonSchema.fields,
  /** Proposals it decided. */
  uses: count,
})
export type DirectorLessonView = Schema.Schema.Type<typeof directorLessonViewSchema>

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
  /** The end of what the chat's agent last said, so the user can judge without opening the chat. */
  excerpt: Schema.optional(excerptText),
  /** The lesson Director followed, as it read then. */
  lesson: Schema.optional(text.check(Schema.isMaxLength(DIRECTOR_LESSON_MAX_CHARS))),
  lessonId: Schema.optional(directorLessonIdSchema),
  /** Director's draft; `sentMessage` holds the text that left, edited or not. Both are null for a retry. */
  message: Schema.NullOr(messageText),
  sentMessage: Schema.NullOr(messageText),
  status: directorProposalStatusSchema,
  approvedBy: Schema.NullOr(directorApprovalSchema),
  /** Director's own Run that made it, so its chat can show the proposal in that turn. */
  directorRunId: Schema.optional(agentRunIdSchema),
  createdAt: timestamp,
  settledAt: Schema.NullOr(timestamp),
})
export type DirectorProposal = Schema.Schema.Type<typeof directorProposalSchema>

export const directorProposalViewSchema = Schema.Struct({
  ...directorProposalSchema.fields,
  projectId: projectIdSchema,
  chatTitle: Schema.String,
  /** Its message still waits in the queue of the chat. */
  queued: Schema.Boolean,
  /** The Run its message started; null until one did. */
  result: Schema.NullOr(Schema.Struct({ status: agentRunStatusSchema, finishedAt: Schema.NullOr(timestamp) })),
})
export type DirectorProposalView = Schema.Schema.Type<typeof directorProposalViewSchema>

export const createDirectorProposalCommandSchema = Schema.Struct({
  id: directorProposalIdSchema,
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  afterRunId: agentRunIdSchema,
  outcome: directorOutcomeSchema,
  reason: reasonText,
  excerpt: Schema.optional(excerptText),
  lesson: directorProposalSchema.fields.lesson,
  lessonId: directorProposalSchema.fields.lessonId,
  message: Schema.NullOr(messageText),
  directorRunId: Schema.optional(agentRunIdSchema),
  createdAt: timestamp,
}).check(Schema.makeFilter(command => (command.outcome === 'message') === (command.message !== null)))
export type CreateDirectorProposalCommand = Schema.Schema.Type<typeof createDirectorProposalCommandSchema>

export const approveDirectorProposalCommandSchema = Schema.Struct({
  proposalId: directorProposalIdSchema,
  approvedBy: directorApprovalSchema,
  /** Null starts the failed turn again; only a `retry` proposal, or the user, allows it. */
  message: Schema.NullOr(messageText),
  approvedAt: timestamp,
  /** Saved only with the approval, so neither is kept without the other. */
  lesson: Schema.optional(directorLessonSchema),
})
export type ApproveDirectorProposalCommand = Schema.Schema.Type<typeof approveDirectorProposalCommandSchema>

export const dismissDirectorProposalCommandSchema = Schema.Struct({
  proposalId: directorProposalIdSchema,
  dismissedAt: timestamp,
})
export type DismissDirectorProposalCommand = Schema.Schema.Type<typeof dismissDirectorProposalCommandSchema>

export const directorProposalQuerySchema = Schema.Struct({
  waitingOnly: Schema.Boolean,
  projectId: Schema.optional(projectIdSchema),
  /** Only the proposal for this turn. */
  turn: Schema.optional(Schema.Struct({ conversationId: conversationIdSchema, afterRunId: agentRunIdSchema })),
  limit: count.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(DIRECTOR_PROPOSALS_PAGE_MAX)),
})
export type DirectorProposalQuery = Schema.Schema.Type<typeof directorProposalQuerySchema>

export const directorChatQuerySchema = Schema.Struct({
  projectIds: Schema.Array(projectIdSchema),
  /** Absent for any age. */
  stoppedAfter: Schema.optional(timestamp),
  taskId: Schema.optional(taskIdSchema),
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
  /** Automatic checks that covered this Run, without the failed ones: most of those read nothing. */
  checks: count,
  /** The failed ones too. */
  checkAttempts: count,
  /** Messages Director sent by itself since the user last wrote in the chat or approved one. */
  directorMessages: count,
})
export type DirectorChatFacts = Schema.Schema.Type<typeof directorChatFactsSchema>

/** Starts the id of a Run made by a check, so it is told apart from a Run the user's message started. */
export const DIRECTOR_CHECK_RUN_PREFIX = 'director-check-run:'
export const isDirectorCheckRun = (runId: string): boolean => runId.startsWith(DIRECTOR_CHECK_RUN_PREFIX)
/** Starts the id of a Run that looks for habits in the user's messages. */
export const DIRECTOR_LEARN_RUN_PREFIX = 'director-learn-run:'
export const isDirectorLearnRun = (runId: string): boolean => runId.startsWith(DIRECTOR_LEARN_RUN_PREFIX)
/** Its prompt is Watchtower's, not the user's words. */
export const isDirectorOwnRun = (runId: string): boolean => isDirectorCheckRun(runId) || isDirectorLearnRun(runId)

export const directorCheckResultSchema = Schema.Union([
  Schema.TaggedStruct('started', { chats: count }),
  /** Every other result started no agent. */
  Schema.TaggedStruct('nothingStopped', {}),
  Schema.TaggedStruct('noProjects', {}),
  Schema.TaggedStruct('noAgent', {}),
  Schema.TaggedStruct('busy', {}),
])
export type DirectorCheckResult = Schema.Schema.Type<typeof directorCheckResultSchema>

export const directorErrorCodeSchema = Schema.Literals([
  'not-found',
  'invalid-request',
  'caller-not-active',
  'order-required',
  'chat-moved-on',
  'chat-not-stopped',
  'already-proposed',
  'lesson-limit',
  'busy',
  'unavailable',
])
export type DirectorErrorCode = Schema.Schema.Type<typeof directorErrorCodeSchema>

export class DirectorError extends Schema.TaggedError<DirectorError>()('DirectorError', {
  code: directorErrorCodeSchema,
  message: Schema.String,
}) {}
export const directorUnavailable = () =>
  new DirectorError({ code: 'unavailable', message: 'Director is unavailable right now.' })

export const directorLessonDraftSchema = Schema.Struct({
  text: directorLessonSchema.fields.text,
  scope: directorLessonScopeSchema,
})
export type DirectorLessonDraft = Schema.Schema.Type<typeof directorLessonDraftSchema>

export const directorChatSchema = Schema.Struct({ taskId: taskIdSchema, conversationId: conversationIdSchema })
export type DirectorChat = Schema.Schema.Type<typeof directorChatSchema>

export const directorOverviewSchema = Schema.Struct({
  settings: directorSettingsSchema,
  chat: Schema.NullOr(directorChatSchema),
  /** Every waiting proposal, newest first. */
  waiting: Schema.Array(directorProposalViewSchema),
  /** The latest proposals of any status, for the cards in Director's chat. */
  recent: Schema.Array(directorProposalViewSchema),
  lessons: Schema.Array(directorLessonViewSchema),
  /** Epoch milliseconds; null while no automatic check is due. */
  nextCheckAt: Schema.NullOr(Schema.Number),
  /** The agent's own session of the open chat, to look its cost up in the ledger. */
  chatSessionId: Schema.NullOr(Schema.String),
  /** Automatic checks only. */
  lastCheck: Schema.NullOr(scheduleRunSchema),
})
export type DirectorOverview = Schema.Schema.Type<typeof directorOverviewSchema>
