import * as Atom from 'effect/reactivity/Atom'

/** A request to show one review comment in the panel of the owner that holds it. */
export interface ReviewCommentRevealRequest {
  readonly ownerKey: string
  readonly path: string
  readonly line: number
  /** The diff section the comment was made in, for comments on a diff. */
  readonly sectionId?: string | undefined
  /** `diff` for a comment on a diff, otherwise the file view. */
  readonly mode: string
}

/** A delivered request; the sequence makes a repeated request for the same comment a new value. */
export interface DeliveredReviewCommentReveal extends ReviewCommentRevealRequest {
  readonly sequence: number
}

/** The latest reveal request of each owner. Readers subscribe to it and act on each new request. */
export const reviewCommentRevealAtom = Atom.family<string, Atom.Writable<DeliveredReviewCommentReveal | null>>(() =>
  Atom.make<DeliveredReviewCommentReveal | null>(null),
)

/** Delivers a reveal request to the owner's panel, file views and diff. */
export const requestReviewCommentRevealAtom = Atom.writable<null, ReviewCommentRevealRequest>(
  () => null,
  (context, request) => {
    const target = reviewCommentRevealAtom(request.ownerKey)
    context.set(target, { ...request, sequence: (context.get(target)?.sequence ?? 0) + 1 })
  },
)
