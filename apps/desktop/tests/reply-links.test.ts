import {
  findReplyLinks,
  parseReplyLinkHref,
  REPLY_LABEL_MAX,
  replyLinkHref,
  replyLinkLabel,
  replyLinkToken,
  withoutReplyLinks,
  withReplyContext,
} from '@watchtower/shared/reply-links'
import { describe, expect, it } from 'vitest'

import { withReplyReference } from '@/renderer/features/workspace/composer/composer-state.js'
import { splitPromptTokens, tokenReferenceKind } from '@/renderer/features/workspace/prompt/prompt-tokens.js'

const target = { taskId: 'task/1', conversationId: 'conversation:1', runId: 'run (1)' }

describe('reply links', () => {
  it('round-trips ids that hold path and link characters', () => {
    const href = replyLinkHref(target)
    expect(href).toBe('watchtower-reply://task%2F1/conversation%3A1/run%20%281%29')
    expect(parseReplyLinkHref(href)).toEqual(target)
    expect(parseReplyLinkHref('watchtower-chat://task/conversation')).toBeNull()
    expect(parseReplyLinkHref('watchtower-reply://task/conversation')).toBeNull()
    expect(parseReplyLinkHref('watchtower-reply://task/conversation/%E0%A4%A')).toBeNull()
  })

  it('labels a reply with the opening of the response on one line, without Markdown', () => {
    expect(replyLinkLabel('## Plan\n\n- **Rename** the [lexer]\\ now')).toBe('Plan - Rename the lexer now')
    expect(replyLinkLabel('   ')).toBe('Response')
    const long = replyLinkLabel('word '.repeat(100))
    expect(Array.from(long)).toHaveLength(REPLY_LABEL_MAX)
    expect(long.endsWith('…')).toBe(true)
  })

  it('finds reply links in text and removes them with the space after each', () => {
    const token = replyLinkToken('It starts in lexer.ts.', target)
    const text = `${token}Why there?`
    expect(findReplyLinks(text)).toEqual([
      expect.objectContaining({ ...target, label: 'It starts in lexer.ts.', start: 0, end: token.length - 1 }),
    ])
    expect(withoutReplyLinks(text)).toBe('Why there?')
    expect(findReplyLinks('[plain](https://example.com)')).toEqual([])
  })

  it('tells the agent which response a message answers, and nothing for other messages', () => {
    const here = withReplyContext(`${replyLinkToken('It starts in lexer.ts.', target)}Why there?`, 'conversation:1')
    expect(here).toContain('<watchtower_reply_to>')
    expect(here).toContain('<reply turn="run (1)">')
    expect(here).toContain('your earlier response in this chat that begins: "It starts in lexer.ts."')
    const elsewhere = withReplyContext(replyLinkToken('Other chat answer', target), 'conversation:2')
    expect(elsewhere).toContain('chat="task/1" conversation="conversation:1"')
    expect(elsewhere).toContain('a response in another chat')
    const twice = withReplyContext(`${replyLinkToken('A', target)}${replyLinkToken('A', target)}`, 'conversation:1')
    expect(twice.match(/<reply /g)).toHaveLength(1)
    expect(withReplyContext('No reply here', 'conversation:1')).toBe('No reply here')
  })
})

describe('composer reply chip', () => {
  it('leads the draft with the reply and replaces an earlier one', () => {
    const first = replyLinkToken('First answer', target)
    const second = replyLinkToken('Second answer', { ...target, runId: 'run-2' })
    expect(withReplyReference('', first)).toBe(first)
    expect(withReplyReference('Keep this text', first)).toBe(`${first}Keep this text`)
    const replaced = withReplyReference(withReplyReference('Keep this text', first), second)
    expect(replaced).toBe(`${second}Keep this text`)
    expect(findReplyLinks(replaced)).toHaveLength(1)
  })

  it('reads a reply link as a reply reference token', () => {
    const token = replyLinkToken('It starts in lexer.ts.', target)
    expect(splitPromptTokens(`${token}Why?`)).toEqual([
      {
        type: 'reference',
        path: replyLinkHref(target),
        kind: 'reply',
        label: 'It starts in lexer.ts.',
        source: token.trimEnd(),
      },
      { type: 'text', text: ' Why?' },
    ])
    expect(tokenReferenceKind('reply')).toBe('reply')
    expect(tokenReferenceKind('pullRequest')).toBe('pullRequest')
    expect(tokenReferenceKind(undefined)).toBe('conversation')
  })
})
