import type { ForgePullRequestDetail, ForgeTarget } from '@watchtower/core/ports/forge-pull-requests'
import { FORGE_DEFINITIONS, forgePullRequestUrl } from '@watchtower/shared/schemas/forges'
import {
  PULL_REQUEST_DIFF_MAX_BYTES,
  PULL_REQUEST_LIST_LIMIT,
  type WorkspacePullRequestSummary,
} from '@watchtower/shared/schemas/workspace-pull-requests'
import * as Config from 'effect/Config'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Redacted from 'effect/Redacted'
import * as Schema from 'effect/Schema'

import { bindForgeAdapter, type ForgeAdapterWith, type ForgeServices } from './adapter.js'
import {
  type ForgeAuthorization,
  forgeHttp,
  type ForgeHttpRequest,
  type ForgeHttpResponse,
  forgeJson,
  nextLink,
} from './http.js'
import { boundedPatch, clip, decodeForgeJson, forgeFailure } from './process.js'
import { patchForPath } from './unified-diff.js'

/** Forgejo serves at most 50 rows a page by default; self-hosted servers may serve fewer. */
const PAGE_SIZE = 50
const MAX_FILES = 3000
const MAX_COMMENTS = 100
const MAX_CHECKS = 200
const MAX_REVIEWS = 500
const MAX_LABELS = 1000
const SHORT = 4096

const timestamp = Schema.DateTimeUtcFromString
const user = Schema.Struct({ login: Schema.String })
const optionalUser = Schema.optional(Schema.NullOr(user))
const users = Schema.optional(Schema.NullOr(Schema.Array(user)))
const label = Schema.Struct({ id: Schema.Number, name: Schema.String })
const optionalNumber = Schema.optional(Schema.NullOr(Schema.Number))
const branch = Schema.Struct({
  ref: Schema.String,
  label: Schema.optional(Schema.NullOr(Schema.String)),
  sha: Schema.String,
  repo: Schema.optional(Schema.NullOr(Schema.Struct({ full_name: Schema.String }))),
})
const pullSchema = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  body: Schema.optional(Schema.NullOr(Schema.String)),
  html_url: Schema.optional(Schema.NullOr(Schema.String)),
  user: optionalUser,
  state: Schema.String,
  draft: Schema.optional(Schema.NullOr(Schema.Boolean)),
  merged: Schema.optional(Schema.NullOr(Schema.Boolean)),
  mergeable: Schema.optional(Schema.NullOr(Schema.Boolean)),
  flow: optionalNumber,
  head: branch,
  base: branch,
  updated_at: timestamp,
  additions: optionalNumber,
  deletions: optionalNumber,
  changed_files: optionalNumber,
  labels: Schema.optional(Schema.NullOr(Schema.Array(label))),
  assignees: users,
  requested_reviewers: users,
})
type Pull = typeof pullSchema.Type
const repositorySchema = Schema.Struct({ default_branch: Schema.optional(Schema.NullOr(Schema.String)) })
const fileSchema = Schema.Struct({ filename: Schema.String, additions: optionalNumber, deletions: optionalNumber })
const commentSchema = Schema.Struct({
  id: Schema.Number,
  body: Schema.optional(Schema.NullOr(Schema.String)),
  user: optionalUser,
  created_at: timestamp,
  html_url: Schema.optional(Schema.NullOr(Schema.String)),
})
const reviewSchema = Schema.Struct({
  id: Schema.Number,
  body: Schema.optional(Schema.NullOr(Schema.String)),
  user: optionalUser,
  state: Schema.String,
  dismissed: Schema.optional(Schema.NullOr(Schema.Boolean)),
  submitted_at: Schema.optional(Schema.NullOr(timestamp)),
  comments_count: optionalNumber,
})
type Review = typeof reviewSchema.Type
const reviewCommentSchema = Schema.Struct({
  ...commentSchema.fields,
  path: Schema.String,
  position: optionalNumber,
  original_position: optionalNumber,
  resolver: optionalUser,
})
type ReviewComment = typeof reviewCommentSchema.Type
const combinedStatusSchema = Schema.Struct({
  total_count: optionalNumber,
  statuses: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          context: Schema.optional(Schema.NullOr(Schema.String)),
          status: Schema.optional(Schema.NullOr(Schema.String)),
          target_url: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      ),
    ),
  ),
})
const createdSchema = Schema.Struct({ number: Schema.Number })

const WIP_TITLE = /^\s*(?:\[WIP\]|WIP:)/i

const count = (value: number | null | undefined) => (Number.isFinite(value) ? Math.max(0, Math.trunc(value ?? 0)) : 0)
const iso = (value: DateTime.Utc) => DateTime.formatIso(value)
const login = (value: { readonly login: string } | null | undefined) => (value?.login ? clip(value.login, SHORT) : null)
const webLink = (value: string | null | undefined, base: string): string | null => {
  if (!value) return null
  try {
    const url = new URL(value, base)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

/** Once its head branch is deleted Forgejo reports `refs/pull/N/head` and keeps the branch name in `label`. */
function headBranch(pull: Pull): string {
  const { ref, label: name, repo } = pull.head
  // An AGit pull request (flow 1) has no branch and a deleted fork leaves no repository to name it on.
  return ref.startsWith('refs/pull/') && name && repo && pull.flow !== 1 ? name : ref
}

function stateOf(pull: Pull): WorkspacePullRequestSummary['state'] {
  if (pull.merged) return 'merged'
  return pull.state === 'closed' ? 'closed' : 'open'
}

const reviewState = (review: Review) =>
  review.dismissed
    ? 'DISMISSED'
    : review.state === 'REQUEST_CHANGES'
      ? 'CHANGES_REQUESTED'
      : review.state === 'COMMENT'
        ? 'COMMENTED'
        : clip(review.state.toUpperCase(), SHORT)

/** Each reviewer's latest verdict decides, as on the forge's own page; comments do not change it. */
function reviewDecision(reviews: readonly Review[], requested: number): string {
  const verdicts = new Map<string, string>()
  for (const review of reviews) {
    const state = reviewState(review)
    const author = review.user?.login
    if (!author) continue
    if (state === 'APPROVED' || state === 'CHANGES_REQUESTED') verdicts.set(author, state)
    else if (state === 'DISMISSED') verdicts.delete(author)
  }
  const states = [...verdicts.values()]
  if (states.includes('CHANGES_REQUESTED')) return 'CHANGES_REQUESTED'
  if (requested > 0) return 'REVIEW_REQUIRED'
  return states.includes('APPROVED') ? 'APPROVED' : ''
}

const checkBucket = (status: string) => {
  switch (status) {
    case 'success':
    case 'warning':
      return 'pass'
    case 'failure':
    case 'error':
      return 'fail'
    case 'skipped':
      return 'skipping'
    case 'cancelled':
      return 'cancel'
    default:
      return 'pending'
  }
}

/** Where an inline comment sits: Forgejo puts a new-side line in `position` and an old-side one in `original_position`. */
function anchorOf(comment: ReviewComment): { readonly side: 'LEFT' | 'RIGHT'; readonly line: number | null } {
  const position = count(comment.position)
  const original = count(comment.original_position)
  if (position > 0) return { side: 'RIGHT', line: position }
  if (original > 0) return { side: 'LEFT', line: original }
  return { side: 'RIGHT', line: null }
}

interface Thread {
  readonly id: string
  readonly path: string
  readonly side: 'LEFT' | 'RIGHT'
  readonly line: number | null
  readonly comments: readonly ReviewComment[]
}

/**
 * Forgejo's API has no thread object: every inline comment belongs to a review, and the web page shows the comments
 * on one line of one file as one conversation. Threads are rebuilt the same way and named by their first comment.
 */
function groupThreads(comments: readonly ReviewComment[]): readonly Thread[] {
  const groups = new Map<string, ReviewComment[]>()
  for (const comment of [...comments].sort(
    (a, b) => DateTime.toEpochMillis(a.created_at) - DateTime.toEpochMillis(b.created_at) || a.id - b.id,
  )) {
    const anchor = anchorOf(comment)
    const key = JSON.stringify([comment.path, anchor.side, anchor.line ?? `comment-${comment.id}`])
    const group = groups.get(key)
    if (group) group.push(comment)
    else groups.set(key, [comment])
  }
  return [...groups.values()].flatMap(group => {
    const [first] = group
    if (!first) return []
    return [{ id: String(first.id), path: first.path, ...anchorOf(first), comments: group }]
  })
}

/**
 * Forgejo and Gitea through their REST API (Codeberg and self-hosted instances). A token saved in Settings wins over
 * FORGEJO_TOKEN and GITEA_TOKEN; without one, reads go out anonymously and changes are refused as signed out.
 */
export const makeForgejoAdapter = Effect.gen(function* () {
  const context = yield* Effect.context<ForgeServices>()

  const origin = (target: ForgeTarget) => {
    const scheme = target.webUrl.startsWith('http://') ? 'http' : 'https'
    return `${scheme}://${target.host}`
  }
  const repoApi = (target: ForgeTarget) =>
    `${origin(target)}/api/v1/repos/${target.repository.split('/').map(encodeURIComponent).join('/')}`
  const pullApi = (target: ForgeTarget, number: number) => `${repoApi(target)}/pulls/${number}`
  const issueApi = (target: ForgeTarget, number: number) => `${repoApi(target)}/issues/${number}`

  const token = Effect.fnUntraced(function* (target: ForgeTarget) {
    const saved = target.credentials.token
    if (saved && Redacted.value(saved).trim()) return saved
    for (const name of FORGE_DEFINITIONS.forgejo.tokenEnvironmentVariables) {
      const value = yield* Config.option(Config.Redacted(name)).pipe(Effect.orElseSucceed(() => Option.none()))
      if (Option.isSome(value) && Redacted.value(value.value).trim()) return value.value
    }
    return null
  })
  const authorization = Effect.fnUntraced(function* (target: ForgeTarget) {
    const value = yield* token(target)
    return value ? ({ _tag: 'token', token: value } satisfies ForgeAuthorization) : null
  })
  /** Changes need a token; an anonymous write would only come back as a 401 or 404. */
  const writeAuthorization = Effect.fnUntraced(function* (target: ForgeTarget) {
    const value = yield* authorization(target)
    if (!value) return yield* forgeFailure('unauthenticated')
    return value
  })

  type Request = Omit<ForgeHttpRequest, 'authorization'>
  const read = <S extends Schema.Top & { readonly DecodingServices: never }>(
    target: ForgeTarget,
    schema: S,
    request: Request,
  ) => Effect.flatMap(authorization(target), auth => forgeJson(schema, { ...request, authorization: auth }))
  const write = (target: ForgeTarget, request: Request) =>
    Effect.flatMap(writeAuthorization(target), auth => forgeHttp({ ...request, authorization: auth }))

  /** Follows `Link` pages on the forge's own origin until `max` rows; a link elsewhere is never sent the token. */
  const pages = Effect.fnUntraced(function* <S extends Schema.Top & { readonly DecodingServices: never }>(
    target: ForgeTarget,
    schema: S,
    url: string,
    max: number,
  ) {
    const auth = yield* authorization(target)
    const rows: S['Type'][] = []
    const separator = url.includes('?') ? '&' : '?'
    let next: string | null = `${url}${separator}limit=${PAGE_SIZE}&page=1`
    while (next && rows.length < max) {
      const response: ForgeHttpResponse = yield* forgeHttp({ url: next, authorization: auth })
      const page: ReadonlyArray<S['Type']> | null = yield* decodeForgeJson(
        Schema.NullOr(Schema.Array(schema)),
        response.text,
      )
      rows.push(...(page ?? []))
      const link = nextLink(response.headers)
      next = link && (page?.length ?? 0) > 0 && sameOrigin(link, url) ? link : null
    }
    return { rows: rows.slice(0, max), more: next !== null || rows.length > max }
  })
  const sameOrigin = (link: string, base: string) => {
    try {
      return new URL(link, base).origin === new URL(base).origin
    } catch {
      return false
    }
  }

  const getPull = (target: ForgeTarget, number: number) => read(target, pullSchema, { url: pullApi(target, number) })

  const summary = (target: ForgeTarget, pull: Pull, decision = ''): WorkspacePullRequestSummary => ({
    number: pull.number,
    title: clip(pull.title, SHORT),
    url: webLink(pull.html_url, origin(target)) ?? forgePullRequestUrl(target, pull.number),
    state: stateOf(pull),
    isDraft: pull.draft ?? WIP_TITLE.test(pull.title),
    author: login(pull.user),
    headRefName: clip(headBranch(pull), SHORT),
    baseRefName: clip(pull.base.ref, SHORT),
    updatedAt: iso(pull.updated_at),
    additions: count(pull.additions),
    deletions: count(pull.deletions),
    reviewDecision: decision,
  })

  const listReviews = (target: ForgeTarget, number: number) =>
    pages(target, reviewSchema, `${pullApi(target, number)}/reviews`, MAX_REVIEWS)

  const loadThreads = Effect.fnUntraced(function* (target: ForgeTarget, number: number) {
    const reviews = yield* listReviews(target, number)
    const withComments = reviews.rows.filter(review => review.state !== 'PENDING' && count(review.comments_count) > 0)
    const comments = yield* Effect.forEach(
      withComments,
      review =>
        read(target, Schema.NullOr(Schema.Array(reviewCommentSchema)), {
          url: `${pullApi(target, number)}/reviews/${review.id}/comments`,
        }),
      { concurrency: 4 },
    )
    return groupThreads(comments.flatMap(rows => rows ?? []))
  })

  const detail = Effect.fn('ForgejoPullRequests.detail')(function* (target: ForgeTarget, number: number) {
    const [pull, files, comments, reviews] = yield* Effect.all(
      [
        getPull(target, number),
        pages(target, fileSchema, `${pullApi(target, number)}/files`, MAX_FILES),
        // Issue comments come back whole; this endpoint ignores paging.
        read(target, Schema.NullOr(Schema.Array(commentSchema)), { url: `${issueApi(target, number)}/comments` }),
        listReviews(target, number),
      ],
      { concurrency: 4 },
    )
    if (!/^[a-fA-F0-9]{7,64}$/.test(pull.head.sha)) return yield* forgeFailure('failed')
    const submitted = reviews.rows.filter(review => review.state !== 'PENDING' && review.state !== 'REQUEST_REVIEW')
    const requested = pull.requested_reviewers ?? []
    const base = summary(target, pull, reviewDecision(submitted, requested.length))
    const changedFiles = Math.max(count(pull.changed_files), files.rows.length)
    const conflicting = pull.mergeable === false
    const open = base.state === 'open'
    const detailed: ForgePullRequestDetail = {
      ...base,
      body: clip(pull.body ?? ''),
      headRevision: pull.head.sha,
      // Forgejo also reports a draft or a pull request whose check has not finished as not mergeable.
      mergeable:
        !open || pull.mergeable == null || (conflicting && base.isDraft)
          ? 'UNKNOWN'
          : conflicting
            ? 'CONFLICTING'
            : 'MERGEABLE',
      mergeStateStatus: !open
        ? 'UNKNOWN'
        : base.isDraft
          ? 'DRAFT'
          : conflicting
            ? 'DIRTY'
            : pull.mergeable == null
              ? 'UNKNOWN'
              : base.reviewDecision === 'CHANGES_REQUESTED'
                ? 'BLOCKED'
                : 'CLEAN',
      changedFiles,
      files: files.rows.map(file => ({
        path: clip(file.filename, SHORT),
        additions: count(file.additions),
        deletions: count(file.deletions),
      })),
      filesTruncated: files.more || files.rows.length < changedFiles,
      labels: (pull.labels ?? []).map(item => clip(item.name, SHORT)),
      assignees: (pull.assignees ?? []).flatMap(item => login(item) ?? []),
      reviewers: requested.flatMap(item => login(item) ?? []),
      comments: (comments ?? []).slice(0, MAX_COMMENTS).map(comment => ({
        id: String(comment.id),
        author: login(comment.user),
        body: clip(comment.body ?? ''),
        url: webLink(comment.html_url, base.url) ?? `${base.url}#issuecomment-${comment.id}`,
        createdAt: iso(comment.created_at),
      })),
      reviews: submitted.slice(0, MAX_COMMENTS).map(review => ({
        id: String(review.id),
        author: login(review.user),
        body: clip(review.body ?? ''),
        state: reviewState(review),
        submittedAt: review.submitted_at ? iso(review.submitted_at) : null,
      })),
    }
    return detailed
  })

  const findThread = Effect.fnUntraced(function* (target: ForgeTarget, number: number, threadId: string) {
    const thread = (yield* loadThreads(target, number)).find(candidate => candidate.id === threadId)
    if (!thread) return yield* forgeFailure('not-found')
    return thread
  })

  const labelCatalog = Effect.fnUntraced(function* (target: ForgeTarget) {
    const owner = target.repository.split('/')[0] ?? ''
    const [repository, organization] = yield* Effect.all(
      [
        pages(target, label, `${repoApi(target)}/labels`, MAX_LABELS),
        // A personal owner has no organization labels; the lookup answers 404 or 403.
        pages(target, label, `${origin(target)}/api/v1/orgs/${encodeURIComponent(owner)}/labels`, MAX_LABELS).pipe(
          Effect.orElseSucceed(() => ({ rows: [], more: false })),
        ),
      ],
      { concurrency: 2 },
    )
    return [...repository.rows, ...organization.rows]
  })

  return bindForgeAdapter(context, {
    kind: 'forgejo',
    repository: Effect.fn('ForgejoPullRequests.repository')(function* (target) {
      const repository = yield* read(target, repositorySchema, { url: repoApi(target) })
      return { defaultBranch: repository.default_branch ? clip(repository.default_branch, SHORT) : null }
    }),
    list: Effect.fn('ForgejoPullRequests.list')(function* (target, request, currentBranch) {
      const wanted = request.state ?? 'open'
      // There is no merged state to ask for: closed rows hold both, told apart by `merged`.
      const state = wanted === 'merged' ? 'closed' : wanted
      const query = request.query?.trim().toLowerCase() ?? ''
      const branchOnly = request.currentBranchOnly && currentBranch ? currentBranch : null
      const listed = yield* pages(
        target,
        pullSchema,
        `${repoApi(target)}/pulls?state=${state}&sort=recentupdate`,
        // Filtering happens here, so read further than one screen before giving up.
        PULL_REQUEST_LIST_LIMIT * 5,
      )
      const items = listed.rows
        .map(pull => summary(target, pull))
        .filter(
          item =>
            (wanted === 'all' || item.state === wanted) &&
            (!branchOnly || item.headRefName === branchOnly) &&
            (!query ||
              item.title.toLowerCase().includes(query) ||
              `#${item.number}` === query ||
              String(item.number) === query),
        )
      return {
        items: items.slice(0, PULL_REQUEST_LIST_LIMIT),
        truncated: items.length > PULL_REQUEST_LIST_LIMIT || listed.more,
      }
    }),
    detail,
    checks: Effect.fn('ForgejoPullRequests.checks')(function* (target, number) {
      const pull = yield* getPull(target, number)
      const combined = yield* read(target, combinedStatusSchema, {
        url: `${repoApi(target)}/commits/${encodeURIComponent(pull.head.sha)}/status?limit=${PAGE_SIZE}`,
      })
      const statuses = combined.statuses ?? []
      return {
        items: statuses.slice(0, MAX_CHECKS).map(status => {
          const name = clip(status.context || 'check', SHORT)
          const raw = (status.status || 'pending').toLowerCase()
          // Forgejo Actions names a status "workflow / job (event)".
          const workflow = name.includes(' / ') ? name.slice(0, name.indexOf(' / ')) : ''
          return {
            name,
            state: clip(raw.toUpperCase(), SHORT),
            bucket: checkBucket(raw),
            link: webLink(status.target_url, origin(target)),
            workflow,
          }
        }),
        truncated: statuses.length > MAX_CHECKS || count(combined.total_count) > Math.min(statuses.length, MAX_CHECKS),
      }
    }),
    diff: Effect.fn('ForgejoPullRequests.diff')(function* (target, number, path) {
      const auth = yield* authorization(target)
      const response = yield* forgeHttp({
        url: `${pullApi(target, number)}.diff`,
        authorization: auth,
        accept: 'text/plain',
      })
      if (path === undefined) return { available: true, ...boundedPatch(response.text, PULL_REQUEST_DIFF_MAX_BYTES) }
      const patch = patchForPath(response.text, path)
      if (patch === null) return yield* forgeFailure('not-found')
      // A binary file or a pure rename has no hunk to show.
      if (!/^@@ /m.test(patch)) return { available: false, patch: '', truncated: false }
      return { available: true, ...boundedPatch(patch, PULL_REQUEST_DIFF_MAX_BYTES) }
    }),
    threads: Effect.fn('ForgejoPullRequests.threads')(function* (target, number) {
      const threads = yield* loadThreads(target, number)
      return {
        items: threads.map(thread => ({
          id: thread.id,
          path: clip(thread.path, SHORT),
          line: thread.line,
          resolved: thread.comments.some(comment => comment.resolver != null),
          commentsTruncated: thread.comments.length > MAX_COMMENTS,
          comments: thread.comments.slice(0, MAX_COMMENTS).map(comment => ({
            id: String(comment.id),
            author: login(comment.user),
            body: clip(comment.body ?? ''),
            url:
              webLink(comment.html_url, origin(target)) ??
              `${forgePullRequestUrl(target, number)}/files#issuecomment-${comment.id}`,
            createdAt: iso(comment.created_at),
          })),
        })),
        nextCursor: null,
      }
    }),
    comment: Effect.fn('ForgejoPullRequests.comment')(function* (target, request) {
      yield* write(target, {
        method: 'POST',
        url: `${issueApi(target, request.number)}/comments`,
        body: { body: request.body },
      })
    }),
    review: Effect.fn('ForgejoPullRequests.review')(function* (target, request) {
      const events = { comment: 'COMMENT', approve: 'APPROVED', 'request-changes': 'REQUEST_CHANGES' } as const
      yield* write(target, {
        method: 'POST',
        url: `${pullApi(target, request.number)}/reviews`,
        body: {
          event: events[request.verdict],
          body: request.body,
          commit_id: request.headRevision,
          comments: (request.comments ?? []).map(comment => ({
            path: comment.path,
            body: comment.body,
            new_position: comment.side === 'RIGHT' ? comment.line : 0,
            old_position: comment.side === 'LEFT' ? comment.line : 0,
          })),
        },
      })
    }),
    reply: Effect.fn('ForgejoPullRequests.reply')(function* (target, request) {
      yield* writeAuthorization(target)
      const thread = yield* findThread(target, request.number, request.threadId)
      // A comment that lacks a line has no place to answer on.
      if (thread.line === null) return yield* forgeFailure('unsupported')
      const pull = yield* getPull(target, request.number)
      // No reply endpoint exists; a comment on the same line joins the conversation on the forge's page.
      yield* write(target, {
        method: 'POST',
        url: `${pullApi(target, request.number)}/reviews`,
        body: {
          event: 'COMMENT',
          body: '',
          commit_id: pull.head.sha,
          comments: [
            {
              path: thread.path,
              body: request.body,
              new_position: thread.side === 'RIGHT' ? thread.line : 0,
              old_position: thread.side === 'LEFT' ? thread.line : 0,
            },
          ],
        },
      })
    }),
    // Resolving a conversation is only offered by the web page, not by the API.
    resolveThread: () => Effect.fail(forgeFailure('unsupported')),
    action: Effect.fn('ForgejoPullRequests.action')(function* (target, request) {
      const url = pullApi(target, request.number)
      switch (request.action) {
        case 'close':
        case 'reopen':
          yield* write(target, {
            method: 'PATCH',
            url,
            body: { state: request.action === 'close' ? 'closed' : 'open' },
          })
          return
        case 'merge': {
          if (!request.headRevision) return yield* forgeFailure('invalid-request')
          const response = yield* write(target, {
            method: 'POST',
            url: `${url}/merge`,
            body: { Do: request.mergeMethod ?? 'squash', head_commit_id: request.headRevision },
            // 405: not mergeable now (conflicts, failing checks, missing approvals).
            accepted: [405],
          })
          if (response.status === 405) return yield* forgeFailure('conflict')
          return
        }
        case 'update-branch':
          yield* write(target, { method: 'POST', url: `${url}/update?style=merge` })
          return
        default:
          // Drafts are only a title prefix, with no endpoint to toggle them.
          return yield* forgeFailure('unsupported')
      }
    }),
    update: Effect.fn('ForgejoPullRequests.update')(function* (target, request) {
      yield* writeAuthorization(target)
      const fields = {
        ...(request.title === undefined ? {} : { title: request.title }),
        ...(request.body === undefined ? {} : { body: request.body }),
      }
      const addLabels = request.addLabels ?? []
      const removeLabels = request.removeLabels ?? []
      const addReviewers = request.addReviewers ?? []
      const removeReviewers = request.removeReviewers ?? []
      if (
        !Object.keys(fields).length &&
        ![addLabels, removeLabels, addReviewers, removeReviewers].some(list => list.length)
      )
        return yield* forgeFailure('invalid-request')
      if (Object.keys(fields).length)
        yield* write(target, { method: 'PATCH', url: pullApi(target, request.number), body: fields })
      if (addLabels.length || removeLabels.length) {
        const [pull, catalog] = yield* Effect.all(
          [getPull(target, request.number), addLabels.length ? labelCatalog(target) : Effect.succeed([])],
          { concurrency: 2 },
        )
        const added = addLabels.map(
          name =>
            catalog.find(item => item.name === name) ??
            catalog.find(item => item.name.toLowerCase() === name.toLowerCase()),
        )
        if (added.some(item => item === undefined)) return yield* forgeFailure('invalid-request')
        const kept = (pull.labels ?? []).filter(item => !removeLabels.includes(item.name))
        const ids = [...new Set([...kept, ...added].flatMap(item => (item ? [item.id] : [])))]
        // Replacing the whole set also removes organization labels, which some versions refuse to delete by id.
        yield* write(target, {
          method: 'PUT',
          url: `${issueApi(target, request.number)}/labels`,
          body: { labels: ids },
        })
      }
      const reviewers = `${pullApi(target, request.number)}/requested_reviewers`
      if (addReviewers.length)
        yield* write(target, { method: 'POST', url: reviewers, body: { reviewers: addReviewers } })
      if (removeReviewers.length)
        yield* write(target, { method: 'DELETE', url: reviewers, body: { reviewers: removeReviewers } })
    }),
    create: Effect.fn('ForgejoPullRequests.create')(function* (target, request) {
      if (!request.head) return yield* forgeFailure('invalid-request')
      // Forgejo marks a draft by its title.
      const title = request.draft && !WIP_TITLE.test(request.title) ? `WIP: ${request.title}` : request.title
      const response = yield* write(target, {
        method: 'POST',
        url: `${repoApi(target)}/pulls`,
        body: { head: request.head, base: request.base, title, body: request.body },
      })
      const created = yield* decodeForgeJson(createdSchema, response.text)
      if (!Number.isSafeInteger(created.number) || created.number < 1) return yield* forgeFailure('failed')
      return created.number
    }),
  } satisfies ForgeAdapterWith<ForgeServices>)
})
