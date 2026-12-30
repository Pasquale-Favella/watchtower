import { chatMessageBody } from '@watchtower/shared/chat-message-text'
import { CHAT_READ_MESSAGE_MAX_CHARS, type ChatMessageSender } from '@watchtower/shared/schemas/chat-messages'
import { agentDriverEventSchema } from '@watchtower/shared/schemas/execution'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

const decodeAgentDriverEvent = Schema.decodeUnknownOption(agentDriverEventSchema)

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

export function transcriptMessages(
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
        }
      | undefined
  }>,
): Array<TranscriptMessage> {
  const messages: Array<TranscriptMessage> = []
  for (const item of [...items].sort((left, right) => left.event.sequence - right.event.sequence)) {
    if (item.userMessage) {
      const sender = item.userMessage.origin === 'chat' ? item.userMessage.chatSender : undefined
      messages.push({
        role: 'user',
        runId: null,
        ...(sender ? { from: sender.title, senderTaskId: sender.taskId } : {}),
        text:
          sender || item.userMessage.origin === 'director'
            ? chatMessageBody(item.userMessage.content)
            : item.userMessage.content,
        sequence: item.event.sequence,
      })
      continue
    }
    const event = item.event
    if (event.kind !== 'driverEvent' || event.payloadTruncated) continue
    const decoded = decodeAgentDriverEvent(event.data['event'])
    if (Option.isNone(decoded) || decoded.value.kind !== 'textDelta') continue
    const last = messages.at(-1)
    if (last?.role === 'agent' && last.runId === event.runId) last.text += decoded.value.text
    else messages.push({ role: 'agent', runId: event.runId, text: decoded.value.text, sequence: event.sequence })
  }
  return messages.filter(message => message.text.trim().length > 0)
}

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
