import type { ForgeTarget } from '@watchtower/core/ports/forge-pull-requests'
import type { WorkspacePullRequestError } from '@watchtower/core/ports/workspace-pull-requests'
import { forgePullRequestUrl } from '@watchtower/shared/schemas/forges'
import {
  PULL_REQUEST_DIFF_MAX_BYTES,
  type WorkspacePullRequestSummary,
} from '@watchtower/shared/schemas/workspace-pull-requests'
import * as Config from 'effect/Config'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Redacted from 'effect/Redacted'
import * as Schema from 'effect/Schema'

import { bindForgeAdapter, type ForgeAdapterWith, type ForgeServices } from './adapter.js'
import { type ForgeAuthorization, forgeHttp, forgeJson } from './http.js'
import { boundedPatch, clip, forgeFailure } from './process.js'
import { patchForPath } from './unified-diff.js'

const API_ORIGIN = 'https://api.bitbucket.org'
const API_ROOT = API_ORIGIN + '/2.0'
/** Bitbucket answers a larger page size with an empty page instead of an error. */
const PAGE_SIZE = 50
const LIST_LIMIT = 100
const FILE_LIMIT = 3000
const COMMENT_PAGES = 20
const CHECK_LIMIT = 200
const THREADS_PER_PAGE = 100
const THREAD_COMMENT_LIMIT = 100
const SHORT_MAX = 4096

const userSchema = Schema.Struct({
  uuid: Schema.optional(Schema.NullOr(Schema.String)),
  account_id: Schema.optional(Schema.NullOr(Schema.String)),
  nickname: Schema.optional(Schema.NullOr(Schema.String)),
  display_name: Schema.optional(Schema.NullOr(Schema.String)),
})
type BitbucketUser = Schema.Schema.Type<typeof userSchema>

const linkSchema = Schema.optional(
  Schema.NullOr(Schema.Struct({ href: Schema.optional(Schema.NullOr(Schema.String)) })),
)

const endpointSchema = Schema.Struct({
  branch: Schema.optional(Schema.NullOr(Schema.Struct({ name: Schema.String }))),
  commit: Schema.optional(Schema.NullOr(Schema.Struct({ hash: Schema.optional(Schema.NullOr(Schema.String)) }))),
})

const pullRequestSchema = Schema.Struct({
  id: Schema.Number,
  title: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.optional(Schema.NullOr(Schema.String)),
  draft: Schema.optional(Schema.NullOr(Schema.Boolean)),
  author: Schema.optional(Schema.NullOr(userSchema)),
  source: endpointSchema,
  destination: endpointSchema,
  updated_on: Schema.optional(Schema.NullOr(Schema.String)),
  reviewers: Schema.optional(Schema.NullOr(Schema.Array(userSchema))),
  participants: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          user: Schema.optional(Schema.NullOr(userSchema)),
          role: Schema.optional(Schema.NullOr(Schema.String)),
          approved: Schema.optional(Schema.NullOr(Schema.Boolean)),
          state: Schema.optional(Schema.NullOr(Schema.String)),
          participated_on: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      ),
    ),
  ),
  links: Schema.optional(Schema.NullOr(Schema.Struct({ html: linkSchema }))),
})
type BitbucketPullRequest = Schema.Schema.Type<typeof pullRequestSchema>

const diffstatSchema = Schema.Struct({
  status: Schema.optional(Schema.NullOr(Schema.String)),
  lines_added: Schema.optional(Schema.NullOr(Schema.Number)),
  lines_removed: Schema.optional(Schema.NullOr(Schema.Number)),
  old: Schema.optional(Schema.NullOr(Schema.Struct({ path: Schema.optional(Schema.NullOr(Schema.String)) }))),
  new: Schema.optional(Schema.NullOr(Schema.Struct({ path: Schema.optional(Schema.NullOr(Schema.String)) }))),
})

const commentSchema = Schema.Struct({
  id: Schema.Number,
  content: Schema.optional(Schema.NullOr(Schema.Struct({ raw: Schema.optional(Schema.NullOr(Schema.String)) }))),
  user: Schema.optional(Schema.NullOr(userSchema)),
  created_on: Schema.optional(Schema.NullOr(Schema.String)),
  deleted: Schema.optional(Schema.NullOr(Schema.Boolean)),
  pending: Schema.optional(Schema.NullOr(Schema.Boolean)),
  parent: Schema.optional(Schema.NullOr(Schema.Struct({ id: Schema.Number }))),
  inline: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        path: Schema.optional(Schema.NullOr(Schema.String)),
        from: Schema.optional(Schema.NullOr(Schema.Number)),
        to: Schema.optional(Schema.NullOr(Schema.Number)),
      }),
    ),
  ),
  resolution: Schema.optional(Schema.NullOr(Schema.Unknown)),
  links: Schema.optional(Schema.NullOr(Schema.Struct({ html: linkSchema }))),
})
type BitbucketComment = Schema.Schema.Type<typeof commentSchema>

const statusSchema = Schema.Struct({
  key: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
})

const pageOf = <S extends Schema.Struct<Schema.Struct.Fields>>(item: S) =>
  Schema.Struct({
    values: Schema.Array(item),
    size: Schema.optional(Schema.NullOr(Schema.Number)),
    next: Schema.optional(Schema.NullOr(Schema.String)),
  })
const pullRequestPageSchema = pageOf(pullRequestSchema)
const diffstatPageSchema = pageOf(diffstatSchema)
const commentPageSchema = pageOf(commentSchema)
const statusPageSchema = pageOf(statusSchema)

interface Page<A> {
  readonly values: readonly A[]
  readonly size?: number | null | undefined
  readonly next?: string | null | undefined
}

const repositorySchema = Schema.Struct({
  mainbranch: Schema.optional(Schema.NullOr(Schema.Struct({ name: Schema.String }))),
})
const commitSchema = Schema.Struct({ hash: Schema.String })
const createdSchema = Schema.Struct({ id: Schema.Number })

const isHexRevision = Schema.is(Schema.String.check(Schema.isPattern(/^[a-fA-F0-9]{7,64}$/)))
const isWebUrl = Schema.is(Schema.String.check(Schema.isMaxLength(8192), Schema.isPattern(/^https?:\/\//)))

const short = (value: string) => clip(value, SHORT_MAX)
const userName = (user: BitbucketUser | null | undefined): string | null => {
  const name = user?.nickname?.trim() || user?.display_name?.trim() || null
  return name ? short(name) : null
}
const isoTime = (value: string | null | undefined): string =>
  value ? Option.match(DateTime.make(value), { onNone: () => short(value), onSome: DateTime.formatIso }) : ''

function pullRequestState(state: string | null | undefined): WorkspacePullRequestSummary['state'] {
  switch (state?.toUpperCase()) {
    case 'MERGED':
      return 'merged'
    case 'DECLINED':
    case 'SUPERSEDED':
      return 'closed'
    default:
      return 'open'
  }
}

const LIST_STATES = {
  open: ['OPEN'],
  closed: ['DECLINED', 'SUPERSEDED'],
  merged: ['MERGED'],
  all: ['OPEN', 'MERGED', 'DECLINED', 'SUPERSEDED'],
} as const

/** A BBQL string literal: the backslash is escaped first so an escaped quote cannot reopen the string. */
const literal = (value: string) => '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"'

const MERGE_STRATEGIES = {
  merge: 'merge_commit',
  squash: 'squash',
  rebase: 'rebase_fast_forward',
} as const

function reviewDecision(pullRequest: BitbucketPullRequest): string {
  const participants = pullRequest.participants ?? []
  if (participants.some(participant => participant.state === 'changes_requested')) return 'CHANGES_REQUESTED'
  if (participants.some(participant => participant.approved === true || participant.state === 'approved'))
    return 'APPROVED'
  return (pullRequest.reviewers ?? []).length > 0 ? 'REVIEW_REQUIRED' : ''
}

function checkBucket(state: string): string {
  switch (state) {
    case 'SUCCESSFUL':
      return 'pass'
    case 'FAILED':
      return 'fail'
    case 'STOPPED':
      return 'cancel'
    default:
      return 'pending'
  }
}

/** Response-supplied page links are followed only on the API origin, where the credential belongs. */
function trustedNext(next: string | null | undefined): string | null {
  if (!next) return null
  try {
    return new URL(next).origin === API_ORIGIN ? next : null
  } catch {
    return null
  }
}

/**
 * Bitbucket Cloud over its REST API 2.0. A token saved in Settings wins: with the account email it is an Atlassian API
 * token sent as Basic credentials, without one a repository, project or workspace access token sent as Bearer.
 * BITBUCKET_TOKEN is the fallback. Without either, reads go out anonymously, which reaches public repositories.
 */
export const makeBitbucketAdapter = Effect.gen(function* () {
  const context = yield* Effect.context<ForgeServices>()

  const authorization = Effect.fnUntraced(function* (target: ForgeTarget): Effect.fn.Return<ForgeAuthorization | null> {
    const { token, email } = target.credentials
    if (token && Redacted.value(token).trim()) {
      const account = email?.trim()
      return account ? { _tag: 'basic', user: account, password: token } : { _tag: 'bearer', token }
    }
    const environment = yield* Config.option(Config.Redacted('BITBUCKET_TOKEN')).pipe(
      Effect.orElseSucceed(() => Option.none<Redacted.Redacted<string>>()),
    )
    return Option.isSome(environment) && Redacted.value(environment.value).trim()
      ? { _tag: 'bearer', token: environment.value }
      : null
  })

  /** Mutations never go out anonymously. */
  const requiredAuthorization = Effect.fnUntraced(function* (target: ForgeTarget) {
    const found = yield* authorization(target)
    return found ?? (yield* forgeFailure('unauthenticated'))
  })

  const repositoryUrl = Effect.fnUntraced(function* (target: ForgeTarget) {
    const [workspace, slug, ...rest] = target.repository.split('/')
    if (target.host !== 'bitbucket.org' || !workspace || !slug || rest.length > 0)
      return yield* forgeFailure('unsupported')
    return API_ROOT + '/repositories/' + encodeURIComponent(workspace) + '/' + encodeURIComponent(slug)
  })

  const pullRequestUrl = Effect.fnUntraced(function* (target: ForgeTarget, number: number) {
    return (yield* repositoryUrl(target)) + '/pullrequests/' + number
  })

  const collect = Effect.fnUntraced(function* <A>(
    first: string,
    maxPages: number,
    read: (url: string) => Effect.Effect<Page<A>, WorkspacePullRequestError, ForgeServices>,
  ) {
    const items: A[] = []
    let size: number | null = null
    let url: string | null = first
    let truncated = false
    for (let page = 0; url !== null; page += 1) {
      if (page >= maxPages) {
        truncated = true
        break
      }
      const response: Page<A> = yield* read(url)
      items.push(...response.values)
      size ??= response.size ?? null
      url = trustedNext(response.next)
      if (response.next && url === null) truncated = true
    }
    return { items, size, truncated }
  })

  const fetchPullRequest = Effect.fnUntraced(function* (
    target: ForgeTarget,
    number: number,
    auth: ForgeAuthorization | null,
  ) {
    return yield* forgeJson(pullRequestSchema, { url: yield* pullRequestUrl(target, number), authorization: auth })
  })

  const summaryOf = (target: ForgeTarget, pullRequest: BitbucketPullRequest, decision = '') => {
    const href = pullRequest.links?.html?.href
    return {
      number: pullRequest.id,
      title: short(pullRequest.title),
      url: href && isWebUrl(href) ? href : forgePullRequestUrl(target, pullRequest.id),
      state: pullRequestState(pullRequest.state),
      isDraft: pullRequest.draft === true,
      author: userName(pullRequest.author),
      headRefName: short(pullRequest.source.branch?.name ?? ''),
      baseRefName: short(pullRequest.destination.branch?.name ?? ''),
      updatedAt: isoTime(pullRequest.updated_on),
      additions: 0,
      deletions: 0,
      reviewDecision: decision,
    } satisfies WorkspacePullRequestSummary
  }

  /** Bitbucket often reports an abbreviated source hash; the commit endpoint gives the full one. */
  const fullRevision = Effect.fnUntraced(function* (
    target: ForgeTarget,
    hash: string | null | undefined,
    auth: ForgeAuthorization | null,
  ) {
    if (!hash || !isHexRevision(hash)) return yield* forgeFailure('failed')
    if (hash.length >= 40) return hash
    const commit = yield* forgeJson(commitSchema, {
      url: (yield* repositoryUrl(target)) + '/commit/' + encodeURIComponent(hash),
      authorization: auth,
    })
    return isHexRevision(commit.hash) ? commit.hash : hash
  })

  const comments = Effect.fnUntraced(function* (target: ForgeTarget, number: number, auth: ForgeAuthorization | null) {
    const first = (yield* pullRequestUrl(target, number)) + '/comments?pagelen=' + PAGE_SIZE
    return yield* collect(first, COMMENT_PAGES, url => forgeJson(commentPageSchema, { url, authorization: auth }))
  })

  const commentOf = (target: ForgeTarget, number: number, comment: BitbucketComment) => {
    const href = comment.links?.html?.href
    return {
      id: String(comment.id),
      author: userName(comment.user),
      body: clip(comment.content?.raw ?? ''),
      url: href && isWebUrl(href) ? href : forgePullRequestUrl(target, number) + '#comment-' + comment.id,
      createdAt: isoTime(comment.created_on),
    }
  }

  const visible = (comment: BitbucketComment) => comment.deleted !== true && comment.pending !== true

  /** A thread is named by its root inline comment; replies and other pull requests' comments are refused. */
  const verifyThread = Effect.fnUntraced(function* (
    target: ForgeTarget,
    number: number,
    threadId: string,
    auth: ForgeAuthorization,
  ) {
    const id = Number(threadId)
    if (!/^[1-9]\d*$/.test(threadId) || !Number.isSafeInteger(id)) return yield* forgeFailure('not-found')
    const comment = yield* forgeJson(commentSchema, {
      url: (yield* pullRequestUrl(target, number)) + '/comments/' + id,
      authorization: auth,
    })
    if (comment.id !== id || !comment.inline?.path || comment.parent) return yield* forgeFailure('not-found')
    return id
  })

  const post = Effect.fnUntraced(function* (url: string, auth: ForgeAuthorization, body?: unknown) {
    yield* forgeHttp({ method: 'POST', url, authorization: auth, ...(body === undefined ? {} : { body }) })
  })

  return bindForgeAdapter(context, {
    kind: 'bitbucket',
    repository: Effect.fn('BitbucketPullRequests.repository')(function* (target) {
      const repository = yield* forgeJson(repositorySchema, {
        url: yield* repositoryUrl(target),
        authorization: yield* authorization(target),
      })
      return { defaultBranch: repository.mainbranch?.name ?? null }
    }),
    list: Effect.fn('BitbucketPullRequests.list')(function* (target, request, currentBranch) {
      const auth = yield* authorization(target)
      const params = new URLSearchParams()
      for (const state of LIST_STATES[request.state ?? 'open']) params.append('state', state)
      params.set('pagelen', String(PAGE_SIZE))
      params.set('sort', '-updated_on')
      const filters: string[] = []
      const query = request.query?.trim()
      if (query) filters.push('(title ~ ' + literal(query) + ' OR description ~ ' + literal(query) + ')')
      if (request.currentBranchOnly && currentBranch) filters.push('source.branch.name = ' + literal(currentBranch))
      if (filters.length > 0) params.set('q', filters.join(' AND '))
      const listed = yield* collect(
        (yield* repositoryUrl(target)) + '/pullrequests?' + params.toString(),
        Math.ceil(LIST_LIMIT / PAGE_SIZE),
        url => forgeJson(pullRequestPageSchema, { url, authorization: auth }),
      )
      return {
        items: listed.items.slice(0, LIST_LIMIT).map(pullRequest => summaryOf(target, pullRequest)),
        truncated: listed.truncated || listed.items.length > LIST_LIMIT,
      }
    }),
    detail: Effect.fn('BitbucketPullRequests.detail')(function* (target, number) {
      const auth = yield* authorization(target)
      const base = yield* pullRequestUrl(target, number)
      const [pullRequest, diffstat, discussion] = yield* Effect.all(
        [
          fetchPullRequest(target, number, auth),
          collect(base + '/diffstat?pagelen=' + PAGE_SIZE, Math.ceil(FILE_LIMIT / PAGE_SIZE), url =>
            forgeJson(diffstatPageSchema, { url, authorization: auth }),
          ),
          comments(target, number, auth),
        ],
        { concurrency: 3 },
      )
      const headRevision = yield* fullRevision(target, pullRequest.source.commit?.hash, auth)
      const files = diffstat.items.slice(0, FILE_LIMIT).map(entry => ({
        path: short(entry.new?.path ?? entry.old?.path ?? ''),
        additions: Math.max(0, entry.lines_added ?? 0),
        deletions: Math.max(0, entry.lines_removed ?? 0),
      }))
      const state = pullRequestState(pullRequest.state)
      const conflicted = diffstat.items.some(entry => entry.status?.toLowerCase().includes('conflict'))
      const mergeable =
        state !== 'open' ? 'UNKNOWN' : conflicted ? 'CONFLICTING' : diffstat.truncated ? 'UNKNOWN' : 'MERGEABLE'
      const decision = reviewDecision(pullRequest)
      const mergeStateStatus =
        state !== 'open'
          ? 'UNKNOWN'
          : pullRequest.draft === true
            ? 'DRAFT'
            : conflicted
              ? 'DIRTY'
              : decision === 'CHANGES_REQUESTED'
                ? 'BLOCKED'
                : mergeable === 'MERGEABLE'
                  ? 'CLEAN'
                  : 'UNKNOWN'
      const reviews = (pullRequest.participants ?? []).flatMap((participant, index) => {
        const verdict =
          participant.state === 'changes_requested'
            ? 'CHANGES_REQUESTED'
            : participant.approved === true || participant.state === 'approved'
              ? 'APPROVED'
              : null
        if (!verdict) return []
        const id = participant.user?.uuid ?? participant.user?.account_id ?? 'participant-' + index
        return [
          {
            id: /^[^\s\0]{1,512}$/.test(id) ? id : 'participant-' + index,
            author: userName(participant.user),
            body: '',
            state: verdict,
            submittedAt: participant.participated_on ? isoTime(participant.participated_on) : null,
          },
        ]
      })
      const changedFiles = Math.max(diffstat.size ?? 0, diffstat.items.length)
      return {
        ...summaryOf(target, pullRequest, decision),
        additions: files.reduce((sum, file) => sum + file.additions, 0),
        deletions: files.reduce((sum, file) => sum + file.deletions, 0),
        body: clip(pullRequest.description ?? ''),
        headRevision,
        mergeable,
        mergeStateStatus,
        changedFiles,
        files,
        filesTruncated: diffstat.truncated || files.length < changedFiles,
        labels: [],
        assignees: [],
        reviewers: (pullRequest.reviewers ?? []).flatMap(reviewer => userName(reviewer) ?? []),
        comments: discussion.items
          .filter(comment => visible(comment) && !comment.inline && (comment.content?.raw ?? '').trim())
          .slice(0, 100)
          .map(comment => commentOf(target, number, comment)),
        reviews: reviews.slice(0, 100),
      }
    }),
    checks: Effect.fn('BitbucketPullRequests.checks')(function* (target, number) {
      const auth = yield* authorization(target)
      const statuses = yield* collect(
        (yield* pullRequestUrl(target, number)) + '/statuses?pagelen=' + PAGE_SIZE,
        Math.ceil(CHECK_LIMIT / PAGE_SIZE),
        url => forgeJson(statusPageSchema, { url, authorization: auth }),
      )
      return {
        items: statuses.items.slice(0, CHECK_LIMIT).map(status => {
          const state = (status.state ?? '').toUpperCase()
          return {
            name: short(status.name?.trim() || status.key?.trim() || 'Build'),
            state: short(state),
            bucket: checkBucket(state),
            link: status.url && isWebUrl(status.url) ? status.url : null,
            workflow: short(status.key ?? ''),
          }
        }),
        truncated: statuses.truncated || statuses.items.length > CHECK_LIMIT,
      }
    }),
    diff: Effect.fn('BitbucketPullRequests.diff')(function* (target, number, path) {
      // Bitbucket redirects to the diff of the resolved commit range on the same API origin, so the
      // credential survives the redirect.
      const response = yield* forgeHttp({
        url: (yield* pullRequestUrl(target, number)) + '/diff',
        authorization: yield* authorization(target),
        accept: 'text/plain',
      })
      if (path === undefined) return { available: true, ...boundedPatch(response.text, PULL_REQUEST_DIFF_MAX_BYTES) }
      const section = patchForPath(response.text, path)
      if (section === null || !/^@@ /m.test(section)) return { available: false, patch: '', truncated: false }
      return { available: true, ...boundedPatch(section, PULL_REQUEST_DIFF_MAX_BYTES) }
    }),
    threads: Effect.fn('BitbucketPullRequests.threads')(function* (target, number, cursor) {
      const offset = cursor === undefined ? 0 : Number(cursor)
      if (!Number.isSafeInteger(offset) || offset < 0) return yield* forgeFailure('invalid-request')
      const listed = yield* comments(target, number, yield* authorization(target))
      const byId = new Map(listed.items.map(comment => [comment.id, comment]))
      const rootOf = (comment: BitbucketComment) => {
        let current = comment
        for (let step = 0; step < byId.size; step += 1) {
          const parent = current.parent ? byId.get(current.parent.id) : undefined
          if (!parent) break
          current = parent
        }
        return current
      }
      const grouped = new Map<number, { root: BitbucketComment; comments: BitbucketComment[] }>()
      for (const comment of listed.items) {
        const root = rootOf(comment)
        if (!root.inline?.path) continue
        const thread = grouped.get(root.id) ?? { root, comments: [] }
        grouped.set(root.id, thread)
        if (visible(comment)) thread.comments.push(comment)
      }
      const threads = [...grouped.values()]
        .filter(thread => thread.comments.length > 0)
        .map(({ root, comments: entries }) => {
          const ordered = entries.toSorted((left, right) =>
            (left.created_on ?? '').localeCompare(right.created_on ?? ''),
          )
          const line = root.inline?.to ?? root.inline?.from ?? null
          return {
            id: String(root.id),
            path: short(root.inline?.path ?? ''),
            line: line !== null && Number.isSafeInteger(line) && line > 0 ? line : null,
            resolved: root.resolution !== null && root.resolution !== undefined,
            comments: ordered.slice(0, THREAD_COMMENT_LIMIT).map(comment => commentOf(target, number, comment)),
            commentsTruncated: listed.truncated || ordered.length > THREAD_COMMENT_LIMIT,
          }
        })
      const end = offset + THREADS_PER_PAGE
      return { items: threads.slice(offset, end), nextCursor: end < threads.length ? String(end) : null }
    }),
    comment: Effect.fn('BitbucketPullRequests.comment')(function* (target, request) {
      const auth = yield* requiredAuthorization(target)
      yield* post((yield* pullRequestUrl(target, request.number)) + '/comments', auth, {
        content: { raw: request.body },
      })
    }),
    review: Effect.fn('BitbucketPullRequests.review')(function* (target, request) {
      const auth = yield* requiredAuthorization(target)
      const base = yield* pullRequestUrl(target, request.number)
      // Bitbucket has no review batch: inline comments go first so a failure never leaves a lone verdict.
      for (const comment of request.comments ?? []) {
        yield* post(base + '/comments', auth, {
          content: { raw: comment.body },
          inline:
            comment.side === 'LEFT'
              ? { path: comment.path, from: comment.line }
              : { path: comment.path, to: comment.line },
        })
      }
      if (request.body.trim()) yield* post(base + '/comments', auth, { content: { raw: request.body } })
      if (request.verdict === 'approve') yield* post(base + '/approve', auth)
      else if (request.verdict === 'request-changes') yield* post(base + '/request-changes', auth)
    }),
    reply: Effect.fn('BitbucketPullRequests.reply')(function* (target, request) {
      const auth = yield* requiredAuthorization(target)
      const id = yield* verifyThread(target, request.number, request.threadId, auth)
      yield* post((yield* pullRequestUrl(target, request.number)) + '/comments', auth, {
        content: { raw: request.body },
        parent: { id },
      })
    }),
    resolveThread: Effect.fn('BitbucketPullRequests.resolveThread')(function* (target, request) {
      const auth = yield* requiredAuthorization(target)
      const id = yield* verifyThread(target, request.number, request.threadId, auth)
      yield* forgeHttp({
        method: request.resolved ? 'POST' : 'DELETE',
        url: (yield* pullRequestUrl(target, request.number)) + '/comments/' + id + '/resolve',
        authorization: auth,
      })
    }),
    action: Effect.fn('BitbucketPullRequests.action')(function* (target, request) {
      if (request.action !== 'close' && request.action !== 'merge') return yield* forgeFailure('unsupported')
      const auth = yield* requiredAuthorization(target)
      const base = yield* pullRequestUrl(target, request.number)
      if (request.action === 'close') return yield* post(base + '/decline', auth)
      if (!request.headRevision) return yield* forgeFailure('invalid-request')
      // The merge endpoint takes no expected head, so the head is compared right before merging.
      const current = yield* fetchPullRequest(target, request.number, auth)
      const head = (current.source.commit?.hash ?? '').toLowerCase()
      const expected = request.headRevision.toLowerCase()
      if (!head || !(expected.startsWith(head) || head.startsWith(expected))) return yield* forgeFailure('conflict')
      yield* post(base + '/merge', auth, { merge_strategy: MERGE_STRATEGIES[request.mergeMethod ?? 'squash'] })
    }),
    update: Effect.fn('BitbucketPullRequests.update')(function* (target, request) {
      if (
        [request.addLabels, request.removeLabels, request.addReviewers, request.removeReviewers].some(
          list => list?.length,
        )
      )
        return yield* forgeFailure('unsupported')
      if (request.title === undefined && request.body === undefined) return yield* forgeFailure('invalid-request')
      const auth = yield* requiredAuthorization(target)
      // Only the named fields are sent, so a concurrent edit of the other one is kept.
      yield* forgeHttp({
        method: 'PUT',
        url: yield* pullRequestUrl(target, request.number),
        authorization: auth,
        body: {
          ...(request.title === undefined ? {} : { title: request.title }),
          ...(request.body === undefined ? {} : { description: request.body }),
        },
      })
    }),
    create: Effect.fn('BitbucketPullRequests.create')(function* (target, request) {
      if (!request.head) return yield* forgeFailure('invalid-request')
      const auth = yield* requiredAuthorization(target)
      const created = yield* forgeJson(createdSchema, {
        method: 'POST',
        url: (yield* repositoryUrl(target)) + '/pullrequests',
        authorization: auth,
        body: {
          title: request.title,
          description: request.body,
          source: { branch: { name: request.head } },
          destination: { branch: { name: request.base } },
          draft: request.draft,
        },
      })
      if (!Number.isSafeInteger(created.id) || created.id < 1) return yield* forgeFailure('failed')
      return created.id
    }),
  } satisfies ForgeAdapterWith<ForgeServices>)
})
