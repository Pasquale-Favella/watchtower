import { chatMessageBody } from '@watchtower/shared/chat-message-text'
import {
  CHAT_READ_MESSAGE_MAX_CHARS,
  type ChatMessageSender,
  chatMessageSenderSchema,
} from '@watchtower/shared/schemas/chat-messages'
import type { DirectorMessage } from '@watchtower/shared/schemas/director-message'
import { agentDriverEventSchema } from '@watchtower/shared/schemas/execution'
import type { ConversationId } from '@watchtower/shared/schemas/workspace'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

import type { WorkspaceStore } from '../../ports/workspace-store.js'

const decodeAgentDriverEvent = Schema.decodeUnknownOption(agentDriverEventSchema)
const decodeSteer = Schema.decodeUnknownOption(
  Schema.Struct({ message: Schema.String, chatSender: Schema.optional(chatMessageSenderSchema) }),
)

const PAGE = 200
/** Bounds one read of a very long turn; the caller continues from `before`. */
const MAX_PAGES = 50

export interface ChatMessageView {
  readonly role: 'user' | 'agent'
  readonly from?: string | undefined
  readonly text: string
  readonly truncated: boolean
}

export interface TranscriptMessage {
  role: 'user' | 'agent'
  runId: string | null
  from?: string
  senderTaskId?: string
  text: string
  sequence: number
}

/** A message the user wrote or approved stays theirs when it starts again. */
function writtenByAgent(origin: string | undefined, director: DirectorMessage | undefined) {
  const author = director?.retry ? director.author : director?.approvedBy
  if (author === 'director') return { from: 'Director' }
  return origin === 'delegation' || author === 'delegation' ? { from: 'Delegated task' } : {}
}

function transcriptMessages(
  items: ReadonlyArray<{
    readonly event: {
      readonly sequence: number
      readonly kind: string
      readonly runId: string
      readonly payloadTruncated?: boolean | undefined
      readonly data: Record<string, unknown>
    }
    readonly userMessage?:
      | {
          readonly content: string
          readonly origin?: string | undefined
          readonly chatSender?: ChatMessageSender | undefined
          readonly director?: DirectorMessage | undefined
        }
      | undefined
  }>,
): Array<TranscriptMessage> {
  const messages: Array<TranscriptMessage> = []
  for (const item of [...items].sort((left, right) => left.event.sequence - right.event.sequence)) {
    if (item.userMessage) {
      const { origin, chatSender, director } = item.userMessage
      const sender = origin === 'chat' ? chatSender : director?.sender
      messages.push({
        role: 'user',
        runId: null,
        ...(sender ? { from: sender.title, senderTaskId: sender.taskId } : writtenByAgent(origin, director)),
        text: sender || director ? chatMessageBody(item.userMessage.content) : item.userMessage.content,
        sequence: item.event.sequence,
      })
      continue
    }
    const event = item.event
    if (event.payloadTruncated) continue
    if (event.kind === 'steerRecorded') {
      const steer = decodeSteer(event.data)
      if (Option.isNone(steer)) continue
      const { message, chatSender } = steer.value
      messages.push({
        role: 'user',
        runId: null,
        ...(chatSender ? { from: chatSender.title, senderTaskId: chatSender.taskId } : {}),
        text: chatSender ? chatMessageBody(message) : message,
        sequence: event.sequence,
      })
      continue
    }
    if (event.kind !== 'driverEvent') continue
    const decoded = decodeAgentDriverEvent(event.data['event'])
    if (Option.isNone(decoded) || decoded.value.kind !== 'textDelta') continue
    const last = messages.at(-1)
    if (last?.role === 'agent' && last.runId === event.runId) last.text += decoded.value.text
    else messages.push({ role: 'agent', runId: event.runId, text: decoded.value.text, sequence: event.sequence })
  }
  return messages
}

/** One agent message can span two pages. */
function joinPages(older: ReadonlyArray<TranscriptMessage>, newer: ReadonlyArray<TranscriptMessage>) {
  const last = older.at(-1)
  const [first, ...rest] = newer
  return last?.role === 'agent' && first?.role === 'agent' && last.runId === first.runId
    ? [...older.slice(0, -1), { ...last, text: last.text + first.text }, ...rest]
    : [...older, ...newer]
}

/** The latest `limit` messages, oldest first. A turn can hold thousands of events between two of them. */
export const readTranscript = Effect.fn('ChatTranscript.read')(function* (
  store: WorkspaceStore['Service'],
  conversationId: ConversationId,
  query: { readonly limit: number; readonly before?: number | undefined },
) {
  let cursor = query.before
  let messages: ReadonlyArray<TranscriptMessage> = []
  for (let read = 0; read < MAX_PAGES; read++) {
    const page = yield* store.readConversationPage(conversationId, 0, PAGE, undefined, {
      direction: 'backward',
      ...(cursor !== undefined ? { beforeSequence: cursor } : {}),
    })
    messages = joinPages(transcriptMessages(page.items), messages)
    const oldest = page.items.reduce((least, item) => Math.min(least, item.event.sequence), Infinity)
    cursor = page.hasMore && oldest > 1 && Number.isFinite(oldest) ? oldest - 1 : undefined
    const said = messages.filter(message => message.text.trim() !== '')
    // One more than asked for, so the oldest one kept is whole.
    if (cursor === undefined || said.length > query.limit) break
  }
  const said = messages.filter(message => message.text.trim() !== '')
  const kept = said.slice(-query.limit)
  const first = kept[0]
  const before = first && kept.length < said.length ? first.sequence - 1 : cursor
  return { messages: kept, before: before !== undefined && before >= 1 ? before : undefined }
})

/** A long agent message keeps its end, where the answer is; a long user message keeps its start. */
export function boundedMessage(message: { role: 'user' | 'agent'; from?: string; text: string }): ChatMessageView {
  const truncated = message.text.length > CHAT_READ_MESSAGE_MAX_CHARS
  const text = !truncated
    ? message.text
    : message.role === 'agent'
      ? message.text.slice(-CHAT_READ_MESSAGE_MAX_CHARS)
      : message.text.slice(0, CHAT_READ_MESSAGE_MAX_CHARS)
  return { role: message.role, ...(message.from ? { from: message.from } : {}), text, truncated }
}
