import { describe, expect, it } from '@watchtower/test-support/effect'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import {
  type DeliveredReviewCommentReveal,
  requestReviewCommentRevealAtom,
  reviewCommentRevealAtom,
} from '@/renderer/features/workspace/right-panel/review-comment-reveal-atoms.js'

describe('review comment reveal', () => {
  it('delivers each request to its owner only, including a repeat of the same comment', () => {
    const registry = AtomRegistry.make()
    try {
      const owner: DeliveredReviewCommentReveal[] = []
      const other: DeliveredReviewCommentReveal[] = []
      registry.subscribe(reviewCommentRevealAtom('conversation-1'), request => {
        if (request) owner.push(request)
      })
      registry.subscribe(reviewCommentRevealAtom('conversation-2'), request => {
        if (request) other.push(request)
      })
      const request = { ownerKey: 'conversation-1', path: 'src/a.ts', line: 4, mode: 'file' }
      registry.set(requestReviewCommentRevealAtom, request)
      registry.set(requestReviewCommentRevealAtom, request)

      expect(owner).toEqual([
        { ...request, sequence: 1 },
        { ...request, sequence: 2 },
      ])
      expect(other).toEqual([])
    } finally {
      registry.dispose()
    }
  })
})
