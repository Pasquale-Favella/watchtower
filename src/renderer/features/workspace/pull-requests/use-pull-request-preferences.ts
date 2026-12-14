import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { useRef, useState } from 'react'

import {
  pullRequestReviewCommentSchema,
  pullRequestReviewRequestSchema,
} from '@/shared/schemas/workspace-pull-requests.js'

const VIEWED_KEY = 'watchtower.workspace.pull-request-viewed.v1'
const viewedSchema = Schema.Record(Schema.String, Schema.Array(Schema.String).check(Schema.isMaxLength(2000)))
const decodeUnknownOptionFromJsonStringViewed = Schema.decodeUnknownOption(Schema.fromJsonString(viewedSchema))
const REVIEW_KEY = 'watchtower.workspace.pull-request-review.v1'
const reviewDraftSchema = Schema.Struct({
  body: Schema.String.check(Schema.isMaxLength(65_536)),
  verdict: pullRequestReviewRequestSchema.fields.verdict,
  comments: Schema.Array(pullRequestReviewCommentSchema).check(Schema.isMaxLength(100)),
})
type ReviewDraft = Schema.Schema.Type<typeof reviewDraftSchema>
const reviewDraftsSchema = Schema.Record(Schema.String, reviewDraftSchema)
const decodeUnknownOptionFromJsonStringReviewDrafts = Schema.decodeUnknownOption(
  Schema.fromJsonString(reviewDraftsSchema),
)
const EMPTY_DRAFT: ReviewDraft = { body: '', verdict: 'comment', comments: [] }

function readReviewDrafts(): Record<string, ReviewDraft> {
  try {
    const raw = localStorage.getItem(REVIEW_KEY)
    if (!raw) return {}
    const decoded = decodeUnknownOptionFromJsonStringReviewDrafts(raw)
    return Option.isSome(decoded) ? decoded.value : {}
  } catch {
    return {}
  }
}

function writeReviewDraft(identity: string, value: ReviewDraft): void {
  try {
    localStorage.setItem(
      REVIEW_KEY,
      JSON.stringify(Object.fromEntries(Object.entries({ ...readReviewDrafts(), [identity]: value }).slice(-100))),
    )
  } catch {
    /* The current review draft remains editable without persistence. */
  }
}

export function usePullRequestReviewDraft(identity: string) {
  const [state, setState] = useState<{ readonly identity: string; readonly value: ReviewDraft }>(() => ({
    identity,
    value: readReviewDrafts()[identity] ?? EMPTY_DRAFT,
  }))
  const value = state.identity === identity ? state.value : (readReviewDrafts()[identity] ?? EMPTY_DRAFT)
  // Updates made back to back before the next render each build on the previous one.
  const latest = useRef<{ readonly identity: string; readonly value: ReviewDraft } | null>(null)
  return {
    value,
    update: (change: (draft: ReviewDraft) => ReviewDraft) => {
      const next = change(latest.current?.identity === identity ? latest.current.value : value)
      latest.current = { identity, value: next }
      setState({ identity, value: next })
      writeReviewDraft(identity, next)
    },
  }
}

function readViewedFiles(): Record<string, readonly string[]> {
  try {
    const value = localStorage.getItem(VIEWED_KEY)
    if (!value) return {}
    const decoded = decodeUnknownOptionFromJsonStringViewed(value)
    return Option.isSome(decoded) ? decoded.value : {}
  } catch {
    return {}
  }
}

export function usePullRequestViewedFiles(identity: string) {
  const [state, setState] = useState<{ readonly identity: string; readonly paths: readonly string[] }>(() => ({
    identity,
    paths: readViewedFiles()[identity] ?? [],
  }))
  const paths = state.identity === identity ? state.paths : (readViewedFiles()[identity] ?? [])
  return {
    paths,
    setViewed: (path: string, viewed: boolean) => {
      const next = viewed ? [...new Set([...paths, path])] : paths.filter(candidate => candidate !== path)
      setState({ identity, paths: next })
      try {
        const stored = { ...readViewedFiles(), [identity]: next }
        localStorage.setItem(VIEWED_KEY, JSON.stringify(Object.fromEntries(Object.entries(stored).slice(-100))))
      } catch {
        /* Review progress stays available for the current view. */
      }
    },
  }
}
