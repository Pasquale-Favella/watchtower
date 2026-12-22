/**
 * Names one assistant turn. The link carries identity only; the turn's text is never copied into
 * the prompt (ADR 0056).
 */

export const REPLY_LINK_SCHEME = 'watchtower-reply'
const REPLY_LINK_PREFIX = `${REPLY_LINK_SCHEME}://`
export const REPLY_LABEL_MAX = 80
/** Replies listed in the agent's note; more stay plain links in the text. */
const MAX_REPLIES = 5

export interface ReplyLinkTarget {
  readonly taskId: string
  readonly conversationId: string
  readonly runId: string
}

/** Ids are opaque: encoded so a slash or colon inside one cannot split the path. */
const encodeSegment = (value: string) =>
  encodeURIComponent(value).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)

export function replyLinkHref(target: ReplyLinkTarget): string {
  return `${REPLY_LINK_PREFIX}${encodeSegment(target.taskId)}/${encodeSegment(target.conversationId)}/${encodeSegment(target.runId)}`
}

/**
 * Drops Markdown markers and the brackets and backslashes that would end or escape a Markdown
 * label.
 */
export function replyLinkLabel(text: string): string {
  const flat = text
    .replace(/[[\]\\\r\n]+/g, ' ')
    .replace(/[`*_#>~|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const characters = Array.from(flat)
  if (characters.length === 0) return 'Response'
  if (characters.length <= REPLY_LABEL_MAX) return flat
  return `${characters
    .slice(0, REPLY_LABEL_MAX - 1)
    .join('')
    .trimEnd()}…`
}

/** With the trailing space every composer chip needs. */
export function replyLinkToken(opening: string, target: ReplyLinkTarget): string {
  return `[${replyLinkLabel(opening)}](${replyLinkHref(target)}) `
}

const SEGMENT = '[A-Za-z0-9._~%-]+'
const HREF_PATTERN = new RegExp(`^${REPLY_LINK_SCHEME}://(${SEGMENT})/(${SEGMENT})/(${SEGMENT})/?$`)

export function parseReplyLinkHref(href: string): ReplyLinkTarget | null {
  const match = HREF_PATTERN.exec(href.trim())
  if (!match?.[1] || !match[2] || !match[3]) return null
  try {
    const taskId = decodeURIComponent(match[1])
    const conversationId = decodeURIComponent(match[2])
    const runId = decodeURIComponent(match[3])
    if (!taskId.trim() || !conversationId.trim() || !runId.trim()) return null
    return { taskId, conversationId, runId }
  } catch {
    return null
  }
}

export interface ReplyLinkMatch extends ReplyLinkTarget {
  readonly label: string
  readonly href: string
  readonly start: number
  readonly end: number
}

const LINK_PATTERN = /\[((?:\\.|[^\]\\\n]){0,512})\]\((watchtower-reply:\/\/[^\s)]{1,900})\)/g

export function findReplyLinks(text: string): readonly ReplyLinkMatch[] {
  if (!text.includes(REPLY_LINK_PREFIX)) return []
  const matches: ReplyLinkMatch[] = []
  for (const match of text.matchAll(LINK_PATTERN)) {
    const href = match[2] ?? ''
    const target = parseReplyLinkHref(href)
    if (!target) continue
    matches.push({
      ...target,
      label: (match[1] ?? '').replaceAll(/\\(.)/g, '$1'),
      href,
      start: match.index,
      end: match.index + match[0].length,
    })
  }
  return matches
}

/** Also removes the space after each link. */
export function withoutReplyLinks(text: string): string {
  let result = ''
  let cursor = 0
  for (const link of findReplyLinks(text)) {
    result += text.slice(cursor, link.start)
    cursor = link.end
    if (text[cursor] === ' ') cursor++
  }
  return result + text.slice(cursor)
}

const attribute = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** Only the text the agent receives gains the note; the stored message keeps its chip. */
export function withReplyContext(prompt: string, conversationId: string): string {
  const seen = new Set<string>()
  const replies = findReplyLinks(prompt).filter(link => {
    const key = JSON.stringify([link.conversationId, link.runId])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  if (replies.length === 0) return prompt
  const entries = replies.slice(0, MAX_REPLIES).map(reply => {
    const here = reply.conversationId === conversationId
    const where = here ? '' : ` chat="${attribute(reply.taskId)}" conversation="${attribute(reply.conversationId)}"`
    return [
      `<reply turn="${attribute(reply.runId)}"${where}>`,
      `The user is replying to ${here ? 'your earlier response in this chat' : 'a response in another chat'} that begins: "${reply.label}". Read their message as an answer to that response.`,
      '</reply>',
    ].join('\n')
  })
  return `${prompt}\n\n${['<watchtower_reply_to>', ...entries, '</watchtower_reply_to>'].join('\n')}`
}
