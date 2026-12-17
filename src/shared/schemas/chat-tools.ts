import * as Schema from 'effect/Schema'

import {
  CHAT_MESSAGE_MAX_CHARS,
  CHAT_WAIT_MAX_MS,
  chatActivitySchema,
  chatDeliverySchema,
  chatMessageErrorCodeSchema,
} from '@/shared/schemas/chat-messages.js'
import { agentAccessModeSchema } from '@/shared/schemas/execution.js'

/**
 * Chat tools of the `watchtower-orchestrator` MCP server. As with the delegation tools, each schema is both the argument
 * validator and the advertised JSON Schema. Keep descriptions terse: the model reads them on every turn.
 */

export const CHAT_TOOL_LIST_MAX = 50
export const CHAT_TOOL_READ_MAX = 50

const idText = Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(256))

const address = {
  chat: idText.annotate({
    description: 'Chat id from chat_list, or the task id in a chat link. A delegated task uses "parent".',
  }),
  conversation: Schema.optionalKey(
    idText.annotate({ description: "Conversation id from a chat link. Omit for the chat's latest conversation." }),
  ),
}

export const chatToolListInputSchema = Schema.Struct({
  search: Schema.optionalKey(
    Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(128)).annotate({
      description: 'Words that must appear in the chat title.',
    }),
  ),
  allProjects: Schema.optionalKey(
    Schema.Boolean.annotate({ description: 'List chats of every project, not only this one.' }),
  ),
  limit: Schema.optionalKey(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(CHAT_TOOL_LIST_MAX),
    ).annotate({ description: 'Default 20.' }),
  ),
})

export const chatToolReadInputSchema = Schema.Struct({
  ...address,
  limit: Schema.optionalKey(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(CHAT_TOOL_READ_MAX),
    ).annotate({ description: 'Latest messages to return. Default 10.' }),
  ),
  before: Schema.optionalKey(
    Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: 'The `before` value of an earlier read, for older messages.',
    }),
  ),
})

export const chatToolSendInputSchema = Schema.Struct({
  ...address,
  message: Schema.String.check(
    Schema.isTrimmed(),
    Schema.isMinLength(1),
    Schema.isMaxLength(CHAT_MESSAGE_MAX_CHARS),
  ).annotate({ description: 'Complete message. The other agent sees it, not your conversation. No secrets.' }),
  mode: Schema.optionalKey(
    Schema.Literals(['auto', 'queue', 'steer']).annotate({
      description:
        'auto (default) steers a running turn or starts or queues one. queue: a new turn. steer: mid-turn only.',
    }),
  ),
  clientRequestId: Schema.optionalKey(
    idText.annotate({ description: 'Idempotency key. The same key repeats the first delivery.' }),
  ),
})

export const chatToolWaitInputSchema = Schema.Struct({
  ...address,
  timeoutMs: Schema.optionalKey(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(CHAT_WAIT_MAX_MS),
    ).annotate({ description: 'Wait limit in ms. Default 30000, maximum 45000.' }),
  ),
})

const summaryFields = {
  chat: Schema.String,
  conversation: Schema.String,
  title: Schema.String,
  project: Schema.String,
  link: Schema.String,
  activity: chatActivitySchema,
}

const messageSchema = Schema.Struct({
  role: Schema.Literals(['user', 'agent']),
  from: Schema.optionalKey(Schema.String),
  text: Schema.String,
  truncated: Schema.optionalKey(Schema.Boolean),
})

export const chatToolListOutputSchema = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      chat: Schema.String,
      title: Schema.String,
      project: Schema.String,
      link: Schema.String,
      activity: chatActivitySchema,
      updatedAt: Schema.String,
    }),
  ).check(Schema.isMaxLength(CHAT_TOOL_LIST_MAX)),
  truncated: Schema.Boolean,
})

export const chatToolReadOutputSchema = Schema.Struct({
  ...summaryFields,
  messages: Schema.Array(messageSchema).check(Schema.isMaxLength(CHAT_TOOL_READ_MAX)),
  before: Schema.optionalKey(Schema.Number),
})

export const chatToolSendOutputSchema = Schema.Struct({
  ...summaryFields,
  delivery: chatDeliverySchema,
  accessMode: agentAccessModeSchema,
  next: Schema.String,
})

export const chatToolWaitOutputSchema = Schema.Struct({
  ...summaryFields,
  timedOut: Schema.Boolean,
  reply: Schema.optionalKey(messageSchema),
  next: Schema.optionalKey(Schema.String),
})

export const chatToolErrorSchema = Schema.Struct({
  code: chatMessageErrorCodeSchema,
  message: Schema.String,
})
