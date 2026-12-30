import type { DirectorMessage } from '@watchtower/shared/schemas/director-message'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'

import { readTranscript } from '../src/application/commands/chat-transcript.js'

const senderOf = (origin: string, director?: Partial<DirectorMessage>) => {
  const item = {
    event: { sequence: 1, kind: 'runQueued', runId: 'r-1', data: {} },
    userMessage: { content: 'Go on.', origin, ...(director ? { director } : {}) },
  }
  const store = { readConversationPage: () => Effect.succeed({ items: [item], hasMore: false }) }
  return Effect.map(readTranscript(store as never, 'c-1' as never, { limit: 5 }), ({ messages }) => messages[0]?.from)
}

describe('readTranscript', () => {
  it.effect('names who wrote a message that is not the words of the user', () =>
    Effect.gen(function* () {
      expect(yield* senderOf('user')).toBeUndefined()
      expect(yield* senderOf('director', { approvedBy: 'user' })).toBeUndefined()
      expect(yield* senderOf('director', { approvedBy: 'director' })).toBe('Director')
      expect(yield* senderOf('delegation')).toBe('Delegated task')
      expect(yield* senderOf('director', { approvedBy: 'user', retry: true, author: 'delegation' })).toBe(
        'Delegated task',
      )
    }),
  )
})
