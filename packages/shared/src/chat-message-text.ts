import { chatLinkHref, chatLinkLabel } from './chat-links.js'
import type { ChatMessageSender } from './schemas/chat-messages.js'

/** Readers match this prefix to strip the note, and the timeline shows the sender instead. */
const SENDER_NOTE_PREFIX = '[Watchtower: the agent in the chat '

/**
 * The sender reads the answer with `chat_wait`; answering with another chat message would deliver
 * it twice and start a chain of replies.
 */
export function chatMessagePrompt(sender: ChatMessageSender, message: string): string {
  const link = `[${chatLinkLabel(sender.title)}](${chatLinkHref({ taskId: sender.taskId, conversationId: sender.conversationId })})`
  return `${SENDER_NOTE_PREFIX}${link} sent this message, not the user. ${replyNote(sender)}]\n\n${message}`
}

/**
 * A parent and its delegate answer through their own channels (ADR 0054); any other message is
 * answered in the receiving turn.
 */
function replyNote(sender: ChatMessageSender): string {
  if (sender.delegation?.from === 'delegate')
    return `It is your delegated task ${sender.delegation.id}, reporting while it works. If it asks something, answer with delegation_send; do not use chat_send. Its result still arrives when it settles.`
  if (sender.delegation?.from === 'parent')
    return 'That agent started this delegated task. Continue your task with this message; to answer or report back before you finish, use chat_send with chat "parent".'
  return 'Answer it in this turn; that agent reads your reply here. Do not answer with chat_send.'
}

/**
 * Shares the chat message prefix, so readers strip it the same way. With `reportBack` the opener
 * wants an answer through `chat_send`, so the note must not forbid it.
 */
export function chatOpenPrompt(sender: ChatMessageSender, message: string, reportBack: boolean): string {
  const link = `[${chatLinkLabel(sender.title)}](${chatLinkHref({ taskId: sender.taskId, conversationId: sender.conversationId })})`
  const reply = reportBack
    ? `When you finish, send your result to that chat with chat_send (chat "${sender.taskId}"), once; it waits for it.`
    : 'Do the work in this chat; the user follows it here. Do not answer with chat_send.'
  return `${SENDER_NOTE_PREFIX}${link} opened this chat and sent this message, not the user. ${reply}]\n\n${message}`
}

export function chatMessageBody(content: string): string {
  if (!content.startsWith(SENDER_NOTE_PREFIX)) return content
  const end = content.indexOf('\n\n')
  return end === -1 ? content : content.slice(end + 2)
}
