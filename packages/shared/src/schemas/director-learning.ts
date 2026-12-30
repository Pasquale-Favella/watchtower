import * as Schema from 'effect/Schema'

import { directorLessonIdSchema, directorLessonSchema, directorLessonScopeSchema } from './director.js'
import { agentRunStatusSchema } from './execution.js'
import { agentRunIdSchema, conversationIdSchema, projectIdSchema, taskIdSchema } from './workspace.js'

export const DIRECTOR_SUGGESTIONS_MAX = 8
/** Said in fewer chats, it is about that work and not a habit. */
export const DIRECTOR_HABIT_MIN_CHATS = 2
export const DIRECTOR_QUOTE_MAX_CHARS = 200
/** Together they bound what one reading costs: about 90,000 characters. */
export const DIRECTOR_LEARN_MESSAGES_MAX = 300
export const DIRECTOR_LEARN_MESSAGES_PER_CHAT = 20
export const DIRECTOR_LEARN_MESSAGE_CHARS = 300

const count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))
const timestamp = directorLessonSchema.fields.createdAt
const lessonText = directorLessonSchema.fields.text

/** The messages of one Project that one reading covers, by event sequence: after `after`, up to `upTo`. */
export const directorReadRangeSchema = Schema.Struct({ projectId: projectIdSchema, after: count, upTo: count })
export type DirectorReadRange = Schema.Schema.Type<typeof directorReadRangeSchema>

/** One message the user wrote, or the start of a long one. */
export const directorUserMessageSchema = Schema.Struct({
  /** Its event sequence. */
  id: count,
  projectId: projectIdSchema,
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  chatTitle: Schema.String,
  text: Schema.String,
})
export type DirectorUserMessage = Schema.Schema.Type<typeof directorUserMessageSchema>

export const directorUserMessageQuerySchema = Schema.Struct({
  ranges: Schema.Array(Schema.Struct({ ...directorReadRangeSchema.fields, upTo: Schema.NullOr(count) })),
})
export type DirectorUserMessageQuery = Schema.Schema.Type<typeof directorUserMessageQuerySchema>

/** Habits that did not become a suggestion, and why. */
export const directorLeftOutSchema = Schema.Struct({ saved: count, rejected: count, unproven: count })
export type DirectorLeftOut = Schema.Schema.Type<typeof directorLeftOutSchema>

/** One time Director read the user's messages to look for habits. */
export const directorReadingSchema = Schema.Struct({
  runId: agentRunIdSchema,
  ranges: Schema.Array(directorReadRangeSchema),
  chats: count,
  messages: count,
  leftOut: directorLeftOutSchema,
  startedAt: timestamp,
  /** Null until Director sent its suggestions. Only a finished reading moves the next one forward. */
  finishedAt: Schema.NullOr(timestamp),
})
export type DirectorReading = Schema.Schema.Type<typeof directorReadingSchema>

export const directorSuggestionIdSchema = Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1)).pipe(
  Schema.brand('DirectorSuggestionId'),
)
export type DirectorSuggestionId = Schema.Schema.Type<typeof directorSuggestionIdSchema>

/** A rule Director found in the user's messages. It is a lesson only once the user approves it. */
export const directorSuggestionSchema = Schema.Struct({
  id: directorSuggestionIdSchema,
  text: lessonText,
  scope: directorLessonScopeSchema,
  /** Chats the user said it in. */
  chats: count,
  /** The user's own words. */
  quote: Schema.Struct({
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(DIRECTOR_QUOTE_MAX_CHARS)),
    projectId: projectIdSchema,
    taskId: taskIdSchema,
    conversationId: conversationIdSchema,
    chatTitle: Schema.String,
  }),
  /** A lesson that says nearly the same. */
  similarTo: Schema.optional(directorLessonIdSchema),
  createdAt: timestamp,
})
export type DirectorSuggestion = Schema.Schema.Type<typeof directorSuggestionSchema>

export const directorSuggestionStatusSchema = Schema.Literals(['waiting', 'approved', 'rejected'])

export const directorLearningRecordSchema = Schema.Struct({
  /** The latest one whose agent started. */
  reading: Schema.NullOr(
    Schema.Struct({ ...directorReadingSchema.fields, runStatus: Schema.NullOr(agentRunStatusSchema) }),
  ),
  /** How far the finished readings got in each Project. */
  readUpTo: Schema.Array(Schema.Struct({ projectId: projectIdSchema, upTo: count })),
  waiting: Schema.Array(directorSuggestionSchema),
  /** Newest first. */
  rejected: Schema.Array(Schema.Struct({ text: lessonText, scope: directorLessonScopeSchema })),
})
export type DirectorLearningRecord = Schema.Schema.Type<typeof directorLearningRecordSchema>

export const finishDirectorReadingCommandSchema = Schema.Struct({
  runId: agentRunIdSchema,
  suggestions: Schema.Array(directorSuggestionSchema).check(Schema.isMaxLength(DIRECTOR_SUGGESTIONS_MAX)),
  leftOut: directorLeftOutSchema,
  finishedAt: timestamp,
})
export type FinishDirectorReadingCommand = Schema.Schema.Type<typeof finishDirectorReadingCommandSchema>

export const answerDirectorSuggestionsCommandSchema = Schema.Union([
  /** The lesson and the answer are saved together. */
  Schema.TaggedStruct('approve', { suggestionId: directorSuggestionIdSchema, lesson: directorLessonSchema }),
  Schema.TaggedStruct('reject', { suggestionIds: Schema.Array(directorSuggestionIdSchema) }),
])
export type AnswerDirectorSuggestionsCommand = Schema.Schema.Type<typeof answerDirectorSuggestionsCommandSchema>

export const directorLearningSchema = Schema.Struct({
  /** Null before the first one. */
  reading: Schema.NullOr(
    Schema.Struct({
      status: Schema.Literals(['reading', 'finished', 'failed']),
      projects: count,
      chats: count,
      messages: count,
      leftOut: directorLeftOutSchema,
      startedAt: timestamp,
    }),
  ),
  suggestions: Schema.Array(directorSuggestionSchema),
})
export type DirectorLearning = Schema.Schema.Type<typeof directorLearningSchema>

export const directorLearnResultSchema = Schema.Union([
  Schema.TaggedStruct('started', { chats: count }),
  /** Every other result started no agent. */
  Schema.TaggedStruct('nothingNew', {}),
  Schema.TaggedStruct('answerFirst', {}),
  Schema.TaggedStruct('noProjects', {}),
  Schema.TaggedStruct('noAgent', {}),
  Schema.TaggedStruct('busy', {}),
])
export type DirectorLearnResult = Schema.Schema.Type<typeof directorLearnResultSchema>
