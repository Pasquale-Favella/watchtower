import { describe, expect, it } from 'vitest'

import {
  chatDragData,
  chatLinkHref,
  chatLinkLabel,
  chatLinkToken,
  findChatLinks,
  parseChatLinkHref,
  readChatDragData,
} from '@/shared/chat-links.js'

describe('chat links', () => {
  it('round-trips a Task and Conversation through the href', () => {
    const href = chatLinkHref({ taskId: 'task:a/b c', conversationId: 'conv(1)' })
    expect(href).toBe('watchtower-chat://task%3Aa%2Fb%20c/conv%281%29')
    expect(parseChatLinkHref(href)).toEqual({ taskId: 'task:a/b c', conversationId: 'conv(1)' })
    expect(parseChatLinkHref('watchtower-chat://task-1')).toEqual({ taskId: 'task-1' })
  })

  it('rejects other destinations and malformed encodings', () => {
    expect(parseChatLinkHref('https://example.com')).toBeNull()
    expect(parseChatLinkHref('watchtower-chat://')).toBeNull()
    expect(parseChatLinkHref('watchtower-chat://%E0%A4%A')).toBeNull()
    expect(parseChatLinkHref('watchtower-chat://a/b/c')).toBeNull()
  })

  it('keeps labels on one line without Markdown brackets', () => {
    expect(chatLinkLabel(' Fix [auth]\nflow ')).toBe('Fix auth flow')
    expect(chatLinkLabel('   ')).toBe('Chat')
    expect(chatLinkToken('Fix', { taskId: 't', conversationId: 'c' })).toBe('[Fix](watchtower-chat://t/c) ')
  })

  it('finds links outside code only', () => {
    const text = [
      'See [Auth fix](watchtower-chat://t1/c1) and [Docs](https://x.dev).',
      '`[Example](watchtower-chat://t2/c2)`',
      '```',
      '[Fenced](watchtower-chat://fenced/c-fenced)',
      '```',
      'Also [Esc \\] aped](watchtower-chat://t4)',
    ].join('\n')
    expect(findChatLinks(text).map(link => [link.label, link.taskId, link.conversationId])).toEqual([
      ['Auth fix', 't1', 'c1'],
      ['Esc ] aped', 't4', undefined],
    ])
  })

  it('carries a chat through a drag and refuses any other payload', () => {
    expect(readChatDragData(chatDragData('Fix auth', { taskId: 't-1' }))).toEqual({
      title: 'Fix auth',
      target: { taskId: 't-1' },
    })
    expect(readChatDragData(chatDragData('Fix', { taskId: 't-1', conversationId: 'c-1' }))?.target).toEqual({
      taskId: 't-1',
      conversationId: 'c-1',
    })
    expect(readChatDragData('')).toBeNull()
    expect(readChatDragData('{"title":"x"}')).toBeNull()
  })
})
