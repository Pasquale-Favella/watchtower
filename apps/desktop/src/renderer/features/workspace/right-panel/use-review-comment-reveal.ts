import { RegistryContext, useAtomSet } from '@effect/atom-react'
import { useContext, useEffect, useEffectEvent } from 'react'

import {
  type DeliveredReviewCommentReveal,
  requestReviewCommentRevealAtom,
  reviewCommentRevealAtom,
  type ReviewCommentRevealRequest,
} from './review-comment-reveal-atoms.js'

export type { ReviewCommentRevealRequest } from './review-comment-reveal-atoms.js'

export function useRequestReviewCommentReveal(): (request: ReviewCommentRevealRequest) => void {
  return useAtomSet(requestReviewCommentRevealAtom)
}

/** Requests made before mounting are not replayed. */
export function useReviewCommentReveal(
  ownerKey: string | undefined,
  onReveal: (request: DeliveredReviewCommentReveal) => void,
): void {
  const registry = useContext(RegistryContext)
  const reveal = useEffectEvent(onReveal)
  useEffect(() => {
    if (ownerKey === undefined) return
    return registry.subscribe(reviewCommentRevealAtom(ownerKey), request => {
      if (request) reveal(request)
    })
  }, [registry, ownerKey])
}
