/**
 * Chat links: a Markdown link whose destination names a Task and one of its Conversations. A user cites a chat with
 * one in the composer, an agent names a chat with one in its reply, and both render as a chip that opens the chat.
 * The link carries identity only; the agent reads the chat on demand (ADR 0051).
 */

import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

export const CHAT_LINK_SCHEME = 'watchtower-chat'
const CHAT_LINK_PREFIX = `${CHAT_LINK_SCHEME}://`
const LABEL_MAX = 200

export interface ChatLinkTarget {
  readonly taskId: string
  /** Absent when the link names the Task as a whole. */
  readonly conversationId?: string | undefined
}

/** Ids are opaque strings; each one is percent-encoded so a slash or space inside it cannot split the path. */
const encodeSegment = (value: string) =>
  encodeURIComponent(value).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)

export function chatLinkHref(target: ChatLinkTarget): string {
  const conversation = target.conversationId ? `/${encodeSegment(target.conversationId)}` : ''
  return `${CHAT_LINK_PREFIX}${encodeSegment(target.taskId)}${conversation}`
}

/** The label is a single line without the brackets and backslashes that would end or escape a Markdown label. */
export function chatLinkLabel(title: string): string {
  const label = title
    .replace(/[[\]\\\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return Array.from(label).slice(0, LABEL_MAX).join('') || 'Chat'
}

/** The composer token for a chat, followed by the space every chip needs. */
export function chatLinkToken(title: string, target: ChatLinkTarget): string {
  return `[${chatLinkLabel(title)}](${chatLinkHref(target)}) `
}

const SEGMENT = '[A-Za-z0-9._~%-]+'
const HREF_PATTERN = new RegExp(`^${CHAT_LINK_SCHEME}://(${SEGMENT})(?:/(${SEGMENT}))?/?$`)

/** The chat a link names, or null for any other destination. A malformed encoding is not a chat link. */
export function parseChatLinkHref(href: string): ChatLinkTarget | null {
  const match = HREF_PATTERN.exec(href.trim())
  if (!match?.[1]) return null
  try {
    const taskId = decodeURIComponent(match[1])
    const conversationId = match[2] ? decodeURIComponent(match[2]) : undefined
    if (!taskId.trim() || (conversationId !== undefined && !conversationId.trim())) return null
    return conversationId ? { taskId, conversationId } : { taskId }
  } catch {
    return null
  }
}

export interface ChatLinkMatch extends ChatLinkTarget {
  readonly label: string
  readonly href: string
  readonly start: number
  readonly end: number
}

const LINK_PATTERN = new RegExp(
  `\\[((?:\\\\.|[^\\]\\\\\\n]){0,512})\\]\\((${CHAT_LINK_SCHEME}://[^\\s)]{1,600})\\)`,
  'g',
)

/** Ranges of fenced and inline code, where a link is an example rather than a reference. */
function codeRanges(text: string): ReadonlyArray<readonly [number, number]> {
  const ranges: Array<readonly [number, number]> = []
  const fence = /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm
  for (const match of text.matchAll(fence)) ranges.push([match.index, match.index + match[0].length])
  const inline = /(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g
  for (const match of text.matchAll(inline)) {
    const start = match.index
    if (!ranges.some(([from, to]) => start >= from && start < to)) ranges.push([start, start + match[0].length])
  }
  return ranges
}

/** Every chat link in Markdown text, in order, skipping links inside code. */
export function findChatLinks(text: string): readonly ChatLinkMatch[] {
  if (!text.includes(CHAT_LINK_PREFIX)) return []
  const code = codeRanges(text)
  const matches: ChatLinkMatch[] = []
  for (const match of text.matchAll(LINK_PATTERN)) {
    const start = match.index
    if (code.some(([from, to]) => start >= from && start < to)) continue
    const href = match[2] ?? ''
    const target = parseChatLinkHref(href)
    if (!target) continue
    matches.push({
      ...target,
      label: (match[1] ?? '').replaceAll(/\\(.)/g, '$1'),
      href,
      start,
      end: start + match[0].length,
    })
  }
  return matches
}

const nonBlank = Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1))
const mentionPathSchema = Schema.Union([
  Schema.fromJsonString(Schema.Tuple([nonBlank, nonBlank])),
  // A bare Task id never starts like a JSON array, so a malformed pair is not read as an id.
  nonBlank.check(Schema.makeFilter(value => !value.startsWith('['))),
])
const decodeUnknownOptionMentionPath = Schema.decodeUnknownOption(mentionPathSchema)

/**
 * The chat a composer mention result names. Its path is the Task id, or a JSON `[taskId, conversationId]` pair when
 * the search matched one Conversation.
 */
export function chatMentionTarget(path: string): ChatLinkTarget | null {
  const decoded = decodeUnknownOptionMentionPath(path)
  if (Option.isNone(decoded)) return null
  const value = decoded.value
  return typeof value === 'string' ? { taskId: value } : { taskId: value[0], conversationId: value[1] }
}

/** The drag type a chat carries from the sidebar to a composer, which drops it as a chat chip. */
export const CHAT_DRAG_TYPE = 'application/x-watchtower-chat-reference'

const chatDragSchema = Schema.fromJsonString(
  Schema.Struct({ title: Schema.String, taskId: nonBlank, conversationId: Schema.optional(nonBlank) }),
)
const decodeUnknownOptionChatDrag = Schema.decodeUnknownOption(chatDragSchema)

/** The drag payload for a chat. */
export function chatDragData(title: string, target: ChatLinkTarget): string {
  return JSON.stringify({
    title,
    taskId: target.taskId,
    ...(target.conversationId ? { conversationId: target.conversationId } : {}),
  })
}

/** The chat a drop carries, or null when the payload is not a chat. */
export function readChatDragData(raw: string): { readonly title: string; readonly target: ChatLinkTarget } | null {
  const decoded = decodeUnknownOptionChatDrag(raw)
  if (Option.isNone(decoded)) return null
  const { title, taskId, conversationId } = decoded.value
  return { title, target: conversationId ? { taskId, conversationId } : { taskId } }
}
