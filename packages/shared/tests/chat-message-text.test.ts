import { describe, expect, it } from 'vitest'

import {
  chatMessageBody,
  chatMessagePrompt,
  directorMessagePrompt,
  directorRetryPrompt,
} from '../src/chat-message-text.js'

describe('retry note', () => {
  it('shows only the failed message', () => {
    expect(chatMessageBody(directorRetryPrompt('Fix it\n\nand test'))).toBe('Fix it\n\nand test')
    expect(chatMessageBody(directorRetryPrompt(directorMessagePrompt('user', 'Go on.')))).toBe('Go on.')
  })

  it("keeps saying that another chat's message is not the user's", () => {
    const fromChat = chatMessagePrompt({ taskId: 't-1', conversationId: 'c-1', title: 'Other' } as never, 'Deploy it.')
    expect(directorRetryPrompt(fromChat)).toContain('not the user')
  })

  it('leaves a native command first in the prompt', () => {
    expect(directorRetryPrompt('/compact')).toBe('/compact')
  })

  it('does not grow when the retry fails too', () => {
    const once = directorRetryPrompt('Fix it')
    expect(directorRetryPrompt(once)).toBe(once)
  })
})
