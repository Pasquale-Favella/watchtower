import { chatLinkHref, chatLinkLabel } from '@/shared/chat-links.js'
import type { ChatMessageSender } from '@/shared/schemas/chat-messages.js'

/** The first line of a chat message names its sender for the receiving agent. The timeline shows the sender instead. */
const SENDER_NOTE_PREFIX = '[Watchtower: the agent in the chat '

/**
 * What the receiving agent reads: a note that another chat's agent, not the user, wrote the message. The answer is the
 * receiving turn itself, which the sender reads with `chat_wait`; answering with another chat message would deliver it
 * twice and start a chain of replies.
 */
export function chatMessagePrompt(sender: ChatMessageSender, message: string): string {
  const link = `[${chatLinkLabel(sender.title)}](${chatLinkHref({ taskId: sender.taskId, conversationId: sender.conversationId })})`
  return `${SENDER_NOTE_PREFIX}${link} sent this message, not the user. Answer it in this turn; that agent reads your reply here. Do not answer with chat_send.]\n\n${message}`
}

/** The message as its sender wrote it, without the sender note. Text without the note is returned unchanged. */
export function chatMessageBody(content: string): string {
  if (!content.startsWith(SENDER_NOTE_PREFIX)) return content
  const end = content.indexOf('\n\n')
  return end === -1 ? content : content.slice(end + 2)
}
