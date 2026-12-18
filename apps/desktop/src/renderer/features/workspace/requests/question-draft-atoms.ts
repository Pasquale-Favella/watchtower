import type { AgentRequest } from '@watchtower/shared/schemas/execution'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import type { QuestionDraft } from './request-drawer-state.js'

const MAX_QUESTION_DRAFTS = 80
const EMPTY_DRAFT: QuestionDraft = { answers: {}, index: 0 }

/** A draft belongs to one request of one Run generation. */
export function questionDraftKey(request: Pick<AgentRequest, 'runId' | 'generation' | 'requestId'>): string {
  return `${request.runId}:${request.generation}:${request.requestId}`
}

/**
 * Every remembered draft, least recently remembered first and at most `MAX_QUESTION_DRAFTS`. Drafts stay in the
 * window's registry, including secret answers; no browser storage is used.
 */
const questionDraftsAtom = Atom.keepAlive(Atom.make<ReadonlyMap<string, QuestionDraft>>(new Map()))

/** One request's draft, keyed by `questionDraftKey`: writing a draft remembers it, writing `null` forgets it. */
export const questionDraftAtom = Atom.family((key: string) =>
  Atom.writable(
    get => get(questionDraftsAtom).get(key) ?? EMPTY_DRAFT,
    (context, draft: QuestionDraft | null) => {
      const drafts = new Map(context.get(questionDraftsAtom))
      drafts.delete(key)
      if (draft !== null) drafts.set(key, draft)
      for (const oldest of drafts.keys()) {
        if (drafts.size <= MAX_QUESTION_DRAFTS) break
        drafts.delete(oldest)
      }
      context.set(questionDraftsAtom, drafts)
    },
  ),
)

/** Remembers the request's draft, or forgets it (`null`). */
export function rememberQuestionDraft(
  registry: AtomRegistry.AtomRegistry,
  request: AgentRequest,
  draft: QuestionDraft | null,
): void {
  registry.set(questionDraftAtom(questionDraftKey(request)), draft)
}
