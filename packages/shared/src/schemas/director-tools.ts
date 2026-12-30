import * as Schema from 'effect/Schema'

import { AUTOMATION_NAME_MAX_CHARS, AUTOMATION_PROMPT_MAX_CHARS, automationDestinationSchema } from './automation.js'
import { chatActivitySchema } from './chat-messages.js'
import {
  DIRECTOR_LESSON_MAX_CHARS,
  DIRECTOR_MESSAGE_MAX_CHARS,
  DIRECTOR_REASON_MAX_CHARS,
  directorOutcomeSchema,
  directorProposalStatusSchema,
} from './director.js'
import { DIRECTOR_QUOTE_MAX_CHARS, DIRECTOR_SUGGESTIONS_MAX, directorLeftOutSchema } from './director-learning.js'
import { agentRunStatusSchema } from './execution.js'
import { intervalMinutesSchema } from './schedule.js'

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

const sequence = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))
const amount = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(100))

export const directorToolMessagesInputSchema = Schema.Struct({
  before: Schema.optionalKey(sequence.annotate({ description: '`before` of the last read, for the older messages.' })),
})

export const directorToolSuggestInputSchema = Schema.Struct({
  habits: Schema.Array(
    Schema.Struct({
      text: bounded(DIRECTOR_LESSON_MAX_CHARS).annotate({ description: 'One rule.' }),
      project: Schema.optionalKey(
        idText.annotate({ description: 'Project id, when it is about that project only. Omit for everywhere.' }),
      ),
      messages: Schema.Array(sequence)
        .check(Schema.isMinLength(2), Schema.isMaxLength(50))
        .annotate({ description: 'Ids of the messages that say it, from at least two chats.' }),
      quote: Schema.optionalKey(
        bounded(DIRECTOR_QUOTE_MAX_CHARS).annotate({
          description: 'The words that say it best, copied exactly from one of those messages.',
        }),
      ),
      similar: Schema.optionalKey(
        idText.annotate({ description: 'Id of the lesson it changes or adds to, if there is one.' }),
      ),
    }),
  ).check(Schema.isMaxLength(DIRECTOR_SUGGESTIONS_MAX)),
  alreadySaved: Schema.optionalKey(amount.annotate({ description: 'Habits you left out because a lesson says them.' })),
  alreadyRejected: Schema.optionalKey(
    amount.annotate({ description: 'Habits you left out because the user rejected them.' }),
  ),
})
export type DirectorToolSuggestInput = Schema.Schema.Type<typeof directorToolSuggestInputSchema>

const automation = idText.annotate({ description: 'Automation id from director_automations.' })

export const directorToolAutomationsInputSchema = Schema.Struct({
  automation: Schema.optionalKey(
    idText.annotate({ description: 'Only this one, with its whole prompt. Long prompts are cut in the full list.' }),
  ),
})

export const directorToolScheduleSchema = Schema.Struct({
  cron: Schema.optionalKey(
    bounded(200).annotate({
      description: 'Five fields: minute hour day month weekday. For fixed times, such as `0 9 * * 1-5`.',
    }),
  ),
  everyMinutes: Schema.optionalKey(
    intervalMinutesSchema.annotate({ description: 'For a rhythm that does not depend on the clock.' }),
  ),
  at: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)).annotate({
      description: 'One single start, as `YYYY-MM-DDTHH:MM`.',
    }),
  ),
}).check(
  Schema.makeFilter(schedule => Object.values(schedule).filter(value => value !== undefined).length === 1, {
    message: 'Give exactly one of cron, everyMinutes and at.',
  }),
)
export type DirectorToolSchedule = Schema.Schema.Type<typeof directorToolScheduleSchema>

export const directorToolAutomationInputSchema = Schema.Struct({
  automation: Schema.optionalKey(
    automation.annotate({
      description: 'Id of the automation to change; then give only what changes. Omit for a new one.',
    }),
  ),
  name: Schema.optionalKey(bounded(AUTOMATION_NAME_MAX_CHARS).annotate({ description: 'A few words.' })),
  prompt: Schema.optionalKey(
    bounded(AUTOMATION_PROMPT_MAX_CHARS).annotate({
      description: 'What the agent does each time. It sees nothing of this chat, so say everything it needs.',
    }),
  ),
  project: Schema.optionalKey(idText.annotate({ description: 'Project name or id.' })),
  schedule: Schema.optionalKey(
    directorToolScheduleSchema.annotate({
      description: 'Exactly one of its fields, in the time zone of this computer. Required for a new one.',
    }),
  ),
  destination: Schema.optionalKey(
    automationDestinationSchema.annotate({
      description:
        '`newChat` (default): a new chat each time. `sameChat`: one chat that remembers. `sameChatFresh`: one chat, no memory of earlier turns.',
    }),
  ),
  connection: Schema.optionalKey(
    idText.annotate({ description: 'Agent to use, by name or id. Only when the user names one. Default: yours.' }),
  ),
  model: Schema.optionalKey(idText.annotate({ description: 'Only when the user names one.' })),
  effort: Schema.optionalKey(idText.annotate({ description: 'Only when the user names one.' })),
})
export type DirectorToolAutomationInput = Schema.Schema.Type<typeof directorToolAutomationInputSchema>

export const directorToolPauseAutomationInputSchema = Schema.Struct({
  automation,
  paused: Schema.Boolean.annotate({ description: '`false` starts it again.' }),
})

export const directorToolDeleteAutomationInputSchema = Schema.Struct({ automation })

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

export const directorToolAutomationOutputSchema = Schema.Struct({
  automation: Schema.String,
  name: Schema.String,
  project: Schema.String,
  prompt: Schema.String,
  /** In words, as the user sees it. */
  schedule: Schema.String,
  destination: automationDestinationSchema,
  paused: Schema.Boolean,
  /** Local times. */
  nextStarts: Schema.Array(Schema.String),
  agent: Schema.String,
  model: Schema.optionalKey(Schema.String),
  /** What came of the last start. */
  lastStart: Schema.optionalKey(Schema.String),
})
export type DirectorToolAutomation = Schema.Schema.Type<typeof directorToolAutomationOutputSchema>

export const directorToolAutomationsOutputSchema = Schema.Struct({
  /** Local time, to work out words like "tomorrow". */
  now: Schema.String,
  timeZone: Schema.String,
  projects: Schema.Array(Schema.String),
  items: Schema.Array(directorToolAutomationOutputSchema),
})
export type DirectorToolAutomations = Schema.Schema.Type<typeof directorToolAutomationsOutputSchema>

export const directorToolDeleteAutomationOutputSchema = Schema.Struct({
  automation: Schema.String,
  deleted: Schema.Literal(true),
})

export const directorToolLessonOutputSchema = Schema.Struct({ lesson: Schema.String, saved: Schema.Literal(true) })
export const directorToolForgetOutputSchema = Schema.Struct({ lesson: Schema.String, forgotten: Schema.Literal(true) })

export const directorToolMessagesOutputSchema = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      chat: Schema.String,
      title: Schema.String,
      project: Schema.String,
      text: Schema.String,
    }),
  ),
  before: Schema.optionalKey(Schema.Number),
})
export type DirectorToolMessages = Schema.Schema.Type<typeof directorToolMessagesOutputSchema>

export const directorToolSuggestOutputSchema = Schema.Struct({
  /** Suggestions the user now sees. */
  waiting: Schema.Number,
  leftOut: directorLeftOutSchema,
})
