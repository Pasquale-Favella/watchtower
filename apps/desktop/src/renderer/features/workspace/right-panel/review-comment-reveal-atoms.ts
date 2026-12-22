import * as Atom from 'effect/reactivity/Atom'

export interface ReviewCommentRevealRequest {
  readonly ownerKey: string
  readonly path: string
  readonly line: number
  /** Set only for comments on a diff. */
  readonly sectionId?: string | undefined
  /** `diff` for a comment on a diff, otherwise the file view. */
  readonly mode: string
}

export interface DeliveredReviewCommentReveal extends ReviewCommentRevealRequest {
  readonly sequence: number
}

export const reviewCommentRevealAtom = Atom.family<string, Atom.Writable<DeliveredReviewCommentReveal | null>>(() =>
  Atom.make<DeliveredReviewCommentReveal | null>(null),
)

export const requestReviewCommentRevealAtom = Atom.writable<null, ReviewCommentRevealRequest>(
  () => null,
  (context, request) => {
    const target = reviewCommentRevealAtom(request.ownerKey)
    context.set(target, { ...request, sequence: (context.get(target)?.sequence ?? 0) + 1 })
  },
)
