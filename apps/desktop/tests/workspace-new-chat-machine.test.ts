import { describe, expect, it } from '@watchtower/test-support/effect'

import {
  NEW_CHAT_DRAFT_MAX_LENGTH,
  NEW_CHAT_DRAFT_RETENTION_MS,
  type NewChatDraftEvent,
  transitionNewChatDraft,
} from '@/renderer/features/workspace/new-chat/new-chat-machine.js'
import { dispatchNewChatDraft } from '@/renderer/features/workspace/new-chat/new-chat-state.js'

const stored = (text: string, updatedAt: number) => JSON.stringify({ text, updatedAt })

describe('new chat draft machine', () => {
  it.each<{
    readonly name: string
    readonly from: string
    readonly event: NewChatDraftEvent
    readonly state: string
    readonly effects: unknown[]
  }>([
    {
      name: 'hydrate with nothing stored',
      from: '',
      event: { type: 'hydrate', stored: null, now: 1 },
      state: '',
      effects: [],
    },
    {
      name: 'hydrate restores a recent draft',
      from: '',
      event: { type: 'hydrate', stored: stored('Plan the release', 10), now: 11 },
      state: 'Plan the release',
      effects: [],
    },
    {
      name: 'hydrate bounds an oversized draft without rewriting it',
      from: '',
      event: { type: 'hydrate', stored: stored('x'.repeat(NEW_CHAT_DRAFT_MAX_LENGTH + 3), 10), now: 11 },
      state: 'x'.repeat(NEW_CHAT_DRAFT_MAX_LENGTH),
      effects: [],
    },
    {
      name: 'hydrate drops and clears an expired draft',
      from: '',
      event: { type: 'hydrate', stored: stored('old', 1), now: NEW_CHAT_DRAFT_RETENTION_MS + 2 },
      state: '',
      effects: [{ type: 'clear' }],
    },
    {
      name: 'hydrate clears a draft of the wrong shape',
      from: '',
      event: { type: 'hydrate', stored: JSON.stringify({ text: 3 }), now: 1 },
      state: '',
      effects: [{ type: 'clear' }],
    },
    {
      name: 'hydrate ignores malformed JSON without clearing it',
      from: '',
      event: { type: 'hydrate', stored: '{broken', now: 1 },
      state: '',
      effects: [],
    },
    {
      name: 'edit saves the bounded text',
      from: '',
      event: { type: 'edit', text: 'y'.repeat(NEW_CHAT_DRAFT_MAX_LENGTH + 1), now: 5 },
      state: 'y'.repeat(NEW_CHAT_DRAFT_MAX_LENGTH),
      effects: [{ type: 'save', draft: { text: 'y'.repeat(NEW_CHAT_DRAFT_MAX_LENGTH), updatedAt: 5 } }],
    },
    {
      name: 'edit to empty clears storage',
      from: 'typed',
      event: { type: 'edit', text: '', now: 5 },
      state: '',
      effects: [{ type: 'clear' }],
    },
    {
      name: 'an acknowledgement clears the draft it sent',
      from: 'sent',
      event: { type: 'clear-if-unchanged', expectedText: 'sent', now: 5 },
      state: '',
      effects: [{ type: 'clear' }],
    },
    {
      name: 'an acknowledgement after newer typing keeps the new draft',
      from: 'newer',
      event: { type: 'clear-if-unchanged', expectedText: 'sent', now: 5 },
      state: 'newer',
      effects: [],
    },
  ])('$name', ({ from, event, state, effects }) => {
    const transition = transitionNewChatDraft(from, event)
    expect(transition.state).toBe(state)
    expect(transition.effects).toEqual(effects)
  })

  it('keeps the draft in the window when storage refuses the write', () => {
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('full')
      },
      removeItem: () => undefined,
    }
    expect(dispatchNewChatDraft(storage, '', { type: 'edit', text: 'kept', now: 1 })).toBe('kept')
  })
})
