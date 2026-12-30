import * as Schema from 'effect/Schema'

import { chatActivitySchema } from './chat-messages.js'
import {
  DIRECTOR_LESSON_MAX_CHARS,
  DIRECTOR_MESSAGE_MAX_CHARS,
  DIRECTOR_REASON_MAX_CHARS,
  directorOutcomeSchema,
  directorProposalStatusSchema,
} from './director.js'
import { agentRunStatusSchema } from './execution.js'

/** Also the advertised JSON Schemas. Keep descriptions terse: the model reads them on every turn. */

export const DIRECTOR_TOOL_READ_MAX = 50

const idText = Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(256))
const bounded = (max: number) => Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(max))
const chat = idText.annotate({ description: 'Chat id from director_chats, or the task id in a chat link.' })
const message = bounded(DIRECTOR_MESSAGE_MAX_CHARS)
const reason = bounded(DIRECTOR_REASON_MAX_CHARS)

export const directorToolChatsInputSchema = Schema.Struct({
  all: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: 'Every recent chat of the projects you follow, not only the ones waiting for a proposal.',
    }),
  ),
})

export const directorToolReadInputSchema = Schema.Struct({
  chat,
  limit: Schema.optionalKey(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(DIRECTOR_TOOL_READ_MAX),
    ).annotate({ description: 'Latest messages to return. Default 10.' }),
  ),
  before: Schema.optionalKey(
    Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)).annotate({
      description: '`before` of the last read, for older messages.',
    }),
  ),
})

export const directorToolProposeInputSchema = Schema.Struct({
  chat,
  outcome: directorOutcomeSchema.annotate({
    description:
      '`message`: a reply you would send. `retry`: start the failed turn again with the same message. `needsUser`: only the user can answer. `finished`: the work is done. `skipped`: nothing useful to do.',
  }),
  reason: reason.annotate({ description: 'Why, in one or two sentences the user reads.' }),
  lesson: Schema.optionalKey(
    idText.annotate({ description: 'Id of the lesson that decided the outcome, if one did.' }),
  ),
  message: Schema.optionalKey(
    message.annotate({ description: 'The reply, written as the user would. Required for `message`, else omit.' }),
  ),
}).check(Schema.makeFilter(input => (input.outcome === 'message') === (input.message !== undefined)))

export const directorToolSendInputSchema = Schema.Struct({
  chat,
  message: Schema.optionalKey(
    message.annotate({
      description: 'The reply, written as the user would. Omit only to start a failed turn again.',
    }),
  ),
  reason: Schema.optionalKey(reason.annotate({ description: 'Why, in one sentence.' })),
})

export const directorToolDismissInputSchema = Schema.Struct({
  proposal: idText.annotate({ description: 'Proposal id from director_context.' }),
})

export const directorToolContextInputSchema = Schema.Struct({})

export const directorToolLessonInputSchema = Schema.Struct({
  lesson: Schema.optionalKey(idText.annotate({ description: 'Id of the lesson to change. Omit for a new one.' })),
  text: bounded(DIRECTOR_LESSON_MAX_CHARS).annotate({ description: 'One rule, in the words of the user.' }),
  scope: Schema.Literals(['everywhere', 'project', 'chat']),
  project: Schema.optionalKey(idText.annotate({ description: 'Project id. Required for scope `project`.' })),
  chat: Schema.optionalKey(idText.annotate({ description: 'Chat id. Required for scope `chat`.' })),
})

export const directorToolForgetInputSchema = Schema.Struct({
  lesson: idText.annotate({ description: 'Lesson id from director_context.' }),
})

const toolChatSchema = Schema.Struct({
  chat: Schema.String,
  title: Schema.String,
  project: Schema.String,
  projectId: Schema.String,
  /** The agent repeats this Markdown link verbatim to name the chat in its reply. */
  link: Schema.String,
  lastRun: agentRunStatusSchema,
  stoppedAt: Schema.String,
  /** Absent when the chat is waiting for a proposal. */
  skip: Schema.optionalKey(Schema.String),
})

export const directorToolChatsOutputSchema = Schema.Struct({ items: Schema.Array(toolChatSchema) })
export type DirectorToolChats = Schema.Schema.Type<typeof directorToolChatsOutputSchema>

const toolLessonSchema = Schema.Struct({ id: Schema.String, text: Schema.String })

export const directorToolReadOutputSchema = Schema.Struct({
  chat: Schema.String,
  title: Schema.String,
  project: Schema.String,
  link: Schema.String,
  activity: chatActivitySchema,
  messages: Schema.Array(
    Schema.Struct({
      role: Schema.Literals(['user', 'agent']),
      from: Schema.optionalKey(Schema.String),
      text: Schema.String,
      truncated: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  before: Schema.optionalKey(Schema.Number),
  /** Why the last Run failed. */
  failure: Schema.optionalKey(Schema.String),
  lessons: Schema.Array(toolLessonSchema),
})
export type DirectorToolTranscript = Schema.Schema.Type<typeof directorToolReadOutputSchema>

export const directorToolProposalOutputSchema = Schema.Struct({
  proposal: Schema.String,
  chat: Schema.String,
  link: Schema.String,
  outcome: directorOutcomeSchema,
  status: directorProposalStatusSchema,
  message: Schema.optionalKey(Schema.String),
  next: Schema.optionalKey(Schema.String),
})
export type DirectorToolProposal = Schema.Schema.Type<typeof directorToolProposalOutputSchema>

export const directorToolContextOutputSchema = Schema.Struct({
  mode: Schema.String,
  instructions: Schema.String,
  projects: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  waiting: Schema.Array(directorToolProposalOutputSchema),
  lessons: Schema.Array(
    Schema.Struct({
      ...toolLessonSchema.fields,
      scope: Schema.String,
      /** Present when the user paused it: it does not apply. */
      paused: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
})
export type DirectorToolContext = Schema.Schema.Type<typeof directorToolContextOutputSchema>

export const directorToolLessonOutputSchema = Schema.Struct({ lesson: Schema.String, saved: Schema.Literal(true) })
export const directorToolForgetOutputSchema = Schema.Struct({ lesson: Schema.String, forgotten: Schema.Literal(true) })
