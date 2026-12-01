import * as Cache from 'effect/Cache'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Redacted from 'effect/Redacted'
import * as Schema from 'effect/Schema'

import type { ForgeTarget } from '@/core/ports/forge-pull-requests.js'
import type { WorkspacePullRequestError } from '@/core/ports/workspace-pull-requests.js'
import { forgePullRequestUrl, normalizeForgeHost } from '@/shared/schemas/forges.js'
import { PULL_REQUEST_DIFF_MAX_BYTES } from '@/shared/schemas/workspace-pull-requests.js'

import { bindForgeAdapter, type ForgeAdapterWith, type ForgeServices } from './adapter.js'
import { type ForgeAuthorization, forgeHttp, type ForgeHttpRequest, nextLink } from './http.js'
import { boundedPatch, clip, decodeForgeJson, forgeFailure, runForgeCommand } from './process.js'

const TOKEN_TTL = Duration.minutes(5)
const PAGE_SIZE = 100
const FILE_PAGES = 30
const MAX_FILES = 3000
const MAX_CHECKS = 200
const THREAD_PAGE_SIZE = 50
const short = (value: string) => clip(value, 4096)

const user = Schema.Struct({ id: Schema.optional(Schema.Number), username: Schema.String })
const optionalString = Schema.optional(Schema.NullOr(Schema.String))
const mergeRequestSchema = Schema.Struct({
  iid: Schema.Number,
  title: Schema.String,
  web_url: Schema.String,
  state: Schema.String,
  draft: Schema.optional(Schema.Boolean),
  work_in_progress: Schema.optional(Schema.Boolean),
  author: Schema.optional(Schema.NullOr(user)),
  source_branch: Schema.String,
  target_branch: Schema.String,
  updated_at: Schema.String,
})
const mergeRequestDetailSchema = Schema.Struct({
  ...mergeRequestSchema.fields,
  description: optionalString,
  sha: optionalString,
  detailed_merge_status: optionalString,
  merge_status: optionalString,
  has_conflicts: Schema.optional(Schema.NullOr(Schema.Boolean)),
  changes_count: optionalString,
  labels: Schema.optional(Schema.Array(Schema.String)),
  assignees: Schema.optional(Schema.NullOr(Schema.Array(user))),
  reviewers: Schema.optional(Schema.NullOr(Schema.Array(user))),
  head_pipeline: Schema.optional(Schema.NullOr(Schema.Struct({ id: Schema.Number }))),
  diff_refs: Schema.optional(
    Schema.NullOr(Schema.Struct({ base_sha: Schema.String, start_sha: Schema.String, head_sha: Schema.String })),
  ),
})
type MergeRequest = Schema.Schema.Type<typeof mergeRequestSchema>
type MergeRequestDetail = Schema.Schema.Type<typeof mergeRequestDetailSchema>
const projectSchema = Schema.Struct({ default_branch: optionalString })
const fileDiffSchema = Schema.Struct({
  old_path: Schema.String,
  new_path: Schema.String,
  diff: optionalString,
  new_file: Schema.optional(Schema.Boolean),
  deleted_file: Schema.optional(Schema.Boolean),
  renamed_file: Schema.optional(Schema.Boolean),
  too_large: Schema.optional(Schema.NullOr(Schema.Boolean)),
  collapsed: Schema.optional(Schema.NullOr(Schema.Boolean)),
})
type FileDiff = Schema.Schema.Type<typeof fileDiffSchema>
const position = Schema.Struct({
  new_path: optionalString,
  old_path: optionalString,
  new_line: Schema.optional(Schema.NullOr(Schema.Number)),
  old_line: Schema.optional(Schema.NullOr(Schema.Number)),
})
const noteSchema = Schema.Struct({
  id: Schema.Number,
  body: Schema.String,
  author: Schema.optional(Schema.NullOr(user)),
  created_at: Schema.String,
  system: Schema.optional(Schema.Boolean),
  type: optionalString,
  resolvable: Schema.optional(Schema.Boolean),
  resolved: Schema.optional(Schema.Boolean),
  position: Schema.optional(Schema.NullOr(position)),
})
type Note = Schema.Schema.Type<typeof noteSchema>
const discussionSchema = Schema.Struct({
  id: Schema.String,
  individual_note: Schema.optional(Schema.Boolean),
  notes: Schema.Array(noteSchema),
})
const approvalsSchema = Schema.Struct({
  approved: Schema.optional(Schema.Boolean),
  approvals_left: Schema.optional(Schema.NullOr(Schema.Number)),
  approved_by: Schema.optional(Schema.Array(Schema.Struct({ user }))),
})
const jobSchema = Schema.Struct({
  name: Schema.String,
  status: Schema.String,
  stage: optionalString,
  web_url: optionalString,
  allow_failure: Schema.optional(Schema.Boolean),
})
const pipelineSchema = Schema.Struct({ id: Schema.Number })
const createdSchema = Schema.Struct({ iid: Schema.Number })

const httpUrl = (value: string | null | undefined) => (value && /^https?:\/\//.test(value) ? value : null)
const DRAFT_PREFIX = /^\s*(?:\[draft\]|\(draft\)|draft:|draft\s+-|\[wip\]|wip:)\s*/i

function summaryState(state: string): 'open' | 'closed' | 'merged' {
  if (state === 'merged') return 'merged'
  if (state === 'closed') return 'closed'
  return 'open'
}

/** GitLab's per-file diff starts at the first hunk; the headers make it a section of a multi-file diff. */
function unifiedSection(file: FileDiff): string {
  const header = [`diff --git a/${file.old_path} b/${file.new_path}`]
  if (file.new_file) header.push('new file mode 100644')
  if (file.deleted_file) header.push('deleted file mode 100644')
  if (file.renamed_file) header.push(`rename from ${file.old_path}`, `rename to ${file.new_path}`)
  header.push(file.new_file ? '--- /dev/null' : `--- a/${file.old_path}`)
  header.push(file.deleted_file ? '+++ /dev/null' : `+++ b/${file.new_path}`)
  const body = (file.diff ?? '').replace(/\n$/, '')
  return `${header.join('\n')}\n${body}\n`
}

function lineCounts(diff: string) {
  let additions = 0
  let deletions = 0
  let inHunk = false
  for (const line of diff.split('\n')) {
    if (line.startsWith('@@')) inHunk = true
    else if (inHunk && line.startsWith('+')) additions += 1
    else if (inHunk && line.startsWith('-')) deletions += 1
  }
  return { additions, deletions }
}

function mergeable(detail: MergeRequestDetail): string {
  const detailed = detail.detailed_merge_status?.toLowerCase()
  if (detail.has_conflicts === true || detailed === 'conflict') return 'CONFLICTING'
  if (detailed === 'mergeable' || detail.merge_status === 'can_be_merged') return 'MERGEABLE'
  if (detail.merge_status === 'cannot_be_merged') return 'CONFLICTING'
  return 'UNKNOWN'
}

const UNKNOWN_MERGE_STATES = new Set(['unchecked', 'checking', 'preparing', 'approvals_syncing'])
function mergeStateStatus(detail: MergeRequestDetail): string {
  const detailed = detail.detailed_merge_status?.toLowerCase()
  if (!detailed || UNKNOWN_MERGE_STATES.has(detailed)) return 'UNKNOWN'
  if (detailed === 'mergeable') return 'CLEAN'
  if (detailed === 'draft_status') return 'DRAFT'
  if (detailed === 'conflict') return 'DIRTY'
  if (detailed === 'need_rebase') return 'BEHIND'
  return 'BLOCKED'
}

function bucket(job: Schema.Schema.Type<typeof jobSchema>): string {
  switch (job.status) {
    case 'success':
      return 'pass'
    case 'failed':
      // A job allowed to fail does not fail its pipeline.
      return job.allow_failure ? 'pass' : 'fail'
    case 'canceled':
    case 'canceling':
      return 'cancel'
    case 'skipped':
    case 'manual':
      return 'skipping'
    default:
      return 'pending'
  }
}

/** The page number that follows, from GitLab's offset pagination headers or its `Link` header. */
function nextPage(headers: Readonly<Record<string, string>>): number | null {
  const header = Number(headers['x-next-page'])
  if (Number.isSafeInteger(header) && header > 0) return header
  const link = nextLink(headers)
  const page = link ? Number(/[?&]page=(d+)/.exec(link)?.[1]) : Number.NaN
  return Number.isSafeInteger(page) && page > 0 ? page : null
}

export interface GitLabEnvironment {
  readonly [name: string]: string | undefined
}

/**
 * GitLab merge requests through REST API v4. A token saved in Settings wins over GITLAB_TOKEN / GITLAB_ACCESS_TOKEN
 * (honoured only for GITLAB_HOST, else gitlab.com), which win over the glab login for the host. Without any token,
 * reads go anonymously, which reaches public projects; writes need a token.
 */
export const makeGitLabAdapterWith = (environment: GitLabEnvironment) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<ForgeServices>()
    const glabToken = yield* Cache.makeWith(
      (key: string) => {
        const [root = '.', host = ''] = key.split('\0')
        return runForgeCommand(root, 'glab', ['config', 'get', 'token', '--host', host], {
          env: { NO_COLOR: '1', GLAB_NO_PROMPT: '1' },
          classify: () => 'unauthenticated',
          timeout: Duration.seconds(10),
        }).pipe(
          Effect.map(output => output.trim()),
          Effect.map(token => (token ? Redacted.make(token) : null)),
          Effect.catch(() => Effect.succeed(null)),
        )
      },
      { capacity: 32, timeToLive: exit => (Exit.isSuccess(exit) && exit.value ? TOKEN_TTL : Duration.zero) },
    )

    const environmentToken = (host: string) => {
      const defaultHost = environment.GITLAB_HOST?.trim() ? normalizeForgeHost(environment.GITLAB_HOST) : 'gitlab.com'
      if (defaultHost !== host) return null
      const token = environment.GITLAB_TOKEN?.trim() || environment.GITLAB_ACCESS_TOKEN?.trim()
      return token ? Redacted.make(token) : null
    }

    const authorization = Effect.fnUntraced(function* (
      target: ForgeTarget,
    ): Effect.fn.Return<ForgeAuthorization | null> {
      const saved = target.credentials.token
      const token =
        (saved && Redacted.value(saved) ? saved : null) ??
        environmentToken(target.host) ??
        (yield* Cache.get(glabToken, `${target.root}\0${target.host}`))
      return token ? { _tag: 'bearer', token } : null
    })

    const requireAuthorization = Effect.fnUntraced(function* (
      target: ForgeTarget,
    ): Effect.fn.Return<ForgeAuthorization, WorkspacePullRequestError> {
      return (yield* authorization(target)) ?? (yield* forgeFailure('unauthenticated'))
    })

    const projectUrl = (target: ForgeTarget) =>
      `https://${target.host}/api/v4/projects/${encodeURIComponent(target.repository)}`
    const mergeRequestUrl = (target: ForgeTarget, number: number) => `${projectUrl(target)}/merge_requests/${number}`

    type Call = Omit<ForgeHttpRequest, 'authorization' | 'url'> & { readonly write?: boolean }
    const call = Effect.fnUntraced(function* (target: ForgeTarget, url: string, options: Call = {}) {
      const { write, ...request } = options
      const auth = write ? yield* requireAuthorization(target) : yield* authorization(target)
      return yield* forgeHttp({ ...request, url, authorization: auth })
    })
    const json = <S extends Schema.Top>(schema: S, target: ForgeTarget, url: string, options: Call = {}) =>
      Effect.flatMap(call(target, url, options), response => decodeForgeJson(schema, response.text))
    const write = (target: ForgeTarget, url: string, method: 'POST' | 'PUT', body?: unknown) =>
      call(target, url, { method, write: true, ...(body === undefined ? {} : { body }) })

    const loadDetail = (target: ForgeTarget, number: number) =>
      json(mergeRequestDetailSchema, target, mergeRequestUrl(target, number))

    /** Every file diff, at most `FILE_PAGES` pages; `more` reports pages left unread. */
    const fileDiffs = Effect.fnUntraced(function* (target: ForgeTarget, number: number) {
      const files: FileDiff[] = []
      let page: number | null = 1
      for (let read = 0; page !== null && read < FILE_PAGES; read += 1) {
        const response = yield* call(
          target,
          `${mergeRequestUrl(target, number)}/diffs?per_page=${PAGE_SIZE}&page=${page}`,
        )
        files.push(...(yield* decodeForgeJson(Schema.Array(fileDiffSchema), response.text)))
        page = nextPage(response.headers)
      }
      return { files, more: page !== null }
    })

    const summary = (target: ForgeTarget, mergeRequest: MergeRequest) => ({
      number: mergeRequest.iid,
      title: short(mergeRequest.title),
      url: httpUrl(mergeRequest.web_url) ?? forgePullRequestUrl(target, mergeRequest.iid),
      state: summaryState(mergeRequest.state),
      isDraft: mergeRequest.draft ?? mergeRequest.work_in_progress ?? false,
      author: mergeRequest.author ? short(mergeRequest.author.username) : null,
      headRefName: short(mergeRequest.source_branch),
      baseRefName: short(mergeRequest.target_branch),
      updatedAt: short(mergeRequest.updated_at),
      additions: 0,
      deletions: 0,
      reviewDecision: '',
    })

    const noteUrl = (target: ForgeTarget, number: number, note: Note) =>
      `${forgePullRequestUrl(target, number)}#note_${note.id}`
    const comment = (target: ForgeTarget, number: number, note: Note) => ({
      id: String(note.id),
      author: note.author ? short(note.author.username) : null,
      body: clip(note.body),
      url: noteUrl(target, number, note),
      createdAt: short(note.created_at),
    })

    const detail = Effect.fn('GitLabPullRequests.detail')(function* (target: ForgeTarget, number: number) {
      const [mergeRequest, diffs, notes, approvals] = yield* Effect.all(
        [
          loadDetail(target, number),
          fileDiffs(target, number),
          // The newest notes; general comments are the ones that are neither system events nor inline.
          json(
            Schema.Array(noteSchema),
            target,
            `${mergeRequestUrl(target, number)}/notes?sort=desc&order_by=created_at&per_page=${PAGE_SIZE}`,
          ),
          // Approvals are a paid feature on some instances; their absence is not a failure.
          call(target, `${mergeRequestUrl(target, number)}/approvals`, { accepted: [403, 404] }).pipe(
            Effect.flatMap(response =>
              response.status >= 200 && response.status < 300
                ? decodeForgeJson(approvalsSchema, response.text)
                : Effect.succeed(null),
            ),
          ),
        ],
        { concurrency: 4 },
      )
      const headRevision = mergeRequest.sha ?? mergeRequest.diff_refs?.head_sha
      if (!headRevision || !/^[a-fA-F0-9]{7,64}$/.test(headRevision)) return yield* forgeFailure('failed')
      const files = diffs.files.map(file => ({ path: short(file.new_path), ...lineCounts(file.diff ?? '') }))
      const reported = Number.parseInt(mergeRequest.changes_count ?? '', 10)
      const changedFiles = Number.isSafeInteger(reported) && reported >= files.length ? reported : files.length
      const reviewDecision = approvals?.approved
        ? (approvals.approved_by?.length ?? 0) > 0
          ? 'APPROVED'
          : ''
        : (approvals?.approvals_left ?? 0) > 0
          ? 'REVIEW_REQUIRED'
          : ''
      const base = summary(target, mergeRequest)
      return {
        ...base,
        additions: files.reduce((total, file) => total + file.additions, 0),
        deletions: files.reduce((total, file) => total + file.deletions, 0),
        reviewDecision,
        body: clip(mergeRequest.description ?? ''),
        headRevision,
        mergeable: mergeable(mergeRequest),
        mergeStateStatus: mergeStateStatus(mergeRequest),
        changedFiles,
        files: files.slice(0, MAX_FILES),
        filesTruncated: diffs.more || files.length < changedFiles,
        labels: (mergeRequest.labels ?? []).map(short),
        assignees: (mergeRequest.assignees ?? []).map(person => short(person.username)),
        reviewers: (mergeRequest.reviewers ?? []).map(person => short(person.username)),
        comments: notes
          .filter(note => !note.system && !note.position && note.type !== 'DiffNote')
          .slice(0, 100)
          .reverse()
          .map(note => comment(target, number, note)),
        reviews: (approvals?.approved_by ?? []).slice(0, 100).map(approval => ({
          id: `approval-${approval.user.username}`,
          author: short(approval.user.username),
          body: '',
          state: 'APPROVED',
          submittedAt: null,
        })),
      }
    })

    const updateDraft = Effect.fnUntraced(function* (target: ForgeTarget, number: number, draft: boolean) {
      const current = yield* loadDetail(target, number)
      const bare = current.title.replace(DRAFT_PREFIX, '')
      const title = draft ? `Draft: ${bare}` : bare
      if (title === current.title) return
      yield* write(target, mergeRequestUrl(target, number), 'PUT', { title })
    })

    const userId = Effect.fnUntraced(function* (target: ForgeTarget, username: string) {
      const users = yield* json(
        Schema.Array(Schema.Struct({ id: Schema.Number, username: Schema.String })),
        target,
        `https://${target.host}/api/v4/users?username=${encodeURIComponent(username)}`,
        { write: true },
      )
      const match = users.find(candidate => candidate.username.toLowerCase() === username.toLowerCase())
      return match?.id ?? (yield* forgeFailure('not-found'))
    })

    return bindForgeAdapter(context, {
      kind: 'gitlab',
      repository: Effect.fn('GitLabPullRequests.repository')(function* (target) {
        const anonymous = (yield* authorization(target)) === null
        const project = yield* json(projectSchema, target, projectUrl(target)).pipe(
          // GitLab answers 404 for a private project it will not show an anonymous caller.
          Effect.catch(error =>
            Effect.fail(anonymous && error.code === 'not-found' ? forgeFailure('unauthenticated') : error),
          ),
        )
        return { defaultBranch: project.default_branch ? short(project.default_branch) : null }
      }),
      list: Effect.fn('GitLabPullRequests.list')(function* (target, request, currentBranch) {
        const states = { open: 'opened', closed: 'closed', merged: 'merged', all: 'all' } as const
        const query = new URLSearchParams({
          state: states[request.state ?? 'open'],
          per_page: String(PAGE_SIZE),
          order_by: 'updated_at',
          sort: 'desc',
        })
        if (request.query) query.set('search', request.query)
        if (request.currentBranchOnly && currentBranch) query.set('source_branch', currentBranch)
        const response = yield* call(target, `${projectUrl(target)}/merge_requests?${query.toString()}`)
        const items = yield* decodeForgeJson(Schema.Array(mergeRequestSchema), response.text)
        return {
          items: items.slice(0, PAGE_SIZE).map(item => summary(target, item)),
          truncated: items.length > PAGE_SIZE || nextPage(response.headers) !== null,
        }
      }),
      detail,
      checks: Effect.fn('GitLabPullRequests.checks')(function* (target, number) {
        const mergeRequest = yield* loadDetail(target, number)
        const pipelineId =
          mergeRequest.head_pipeline?.id ??
          (yield* json(
            Schema.Array(pipelineSchema),
            target,
            `${mergeRequestUrl(target, number)}/pipelines?per_page=1`,
          ))[0]?.id
        if (pipelineId === undefined) return { items: [], truncated: false }
        const jobs: Schema.Schema.Type<typeof jobSchema>[] = []
        let page: number | null = 1
        while (page !== null && jobs.length < MAX_CHECKS) {
          const response = yield* call(
            target,
            `${projectUrl(target)}/pipelines/${pipelineId}/jobs?per_page=${PAGE_SIZE}&page=${page}`,
          )
          jobs.push(...(yield* decodeForgeJson(Schema.Array(jobSchema), response.text)))
          page = nextPage(response.headers)
        }
        return {
          items: jobs.slice(0, MAX_CHECKS).map(job => ({
            name: short(job.name),
            state: short(job.status.toUpperCase()),
            bucket: bucket(job),
            link: httpUrl(job.web_url),
            workflow: short(job.stage ?? ''),
          })),
          truncated: jobs.length > MAX_CHECKS || page !== null,
        }
      }),
      diff: Effect.fn('GitLabPullRequests.diff')(function* (target, number, path) {
        const { files, more } = yield* fileDiffs(target, number)
        if (path === undefined) {
          const bounded = boundedPatch(files.map(unifiedSection).join(''), PULL_REQUEST_DIFF_MAX_BYTES)
          return { available: true, patch: bounded.patch, truncated: bounded.truncated || more }
        }
        const file = files.find(candidate => candidate.new_path === path || candidate.old_path === path)
        if (!file) return yield* more ? forgeFailure('output-limit') : forgeFailure('not-found')
        // A binary file, or one too large for GitLab to render, comes without hunks.
        if (!file.diff?.includes('@@')) return { available: false, patch: '', truncated: file.too_large === true }
        return { available: true, ...boundedPatch(unifiedSection(file), PULL_REQUEST_DIFF_MAX_BYTES) }
      }),
      threads: Effect.fn('GitLabPullRequests.threads')(function* (target, number, cursor) {
        const page = cursor === undefined ? 1 : Number(cursor)
        if (!Number.isSafeInteger(page) || page < 1) return yield* forgeFailure('invalid-request')
        const response = yield* call(
          target,
          `${mergeRequestUrl(target, number)}/discussions?per_page=${THREAD_PAGE_SIZE}&page=${page}`,
        )
        const discussions = yield* decodeForgeJson(Schema.Array(discussionSchema), response.text)
        const next = nextPage(response.headers)
        return {
          items: discussions.flatMap(discussion => {
            const notes = discussion.notes.filter(note => !note.system)
            const first = notes[0]
            if (!first?.position) return []
            const resolvable = notes.filter(note => note.resolvable)
            return [
              {
                id: discussion.id,
                path: short(first.position.new_path ?? first.position.old_path ?? ''),
                line: first.position.new_line ?? first.position.old_line ?? null,
                resolved: resolvable.length > 0 && resolvable.every(note => note.resolved),
                comments: notes.slice(0, 100).map(note => comment(target, number, note)),
                commentsTruncated: notes.length > 100,
              },
            ]
          }),
          nextCursor: next === null ? null : String(next),
        }
      }),
      comment: Effect.fn('GitLabPullRequests.comment')(function* (target, request) {
        yield* write(target, `${mergeRequestUrl(target, request.number)}/notes`, 'POST', { body: request.body })
      }),
      review: Effect.fn('GitLabPullRequests.review')(function* (target, request) {
        if (request.verdict === 'request-changes') return yield* forgeFailure('unsupported')
        yield* requireAuthorization(target)
        const url = mergeRequestUrl(target, request.number)
        if (request.comments?.length) {
          const refs = (yield* loadDetail(target, request.number)).diff_refs
          if (!refs) return yield* forgeFailure('conflict')
          for (const inline of request.comments) {
            yield* write(target, `${url}/discussions`, 'POST', {
              body: inline.body,
              position: {
                position_type: 'text',
                base_sha: refs.base_sha,
                start_sha: refs.start_sha,
                head_sha: refs.head_sha,
                old_path: inline.path,
                new_path: inline.path,
                ...(inline.side === 'LEFT' ? { old_line: inline.line } : { new_line: inline.line }),
              },
            })
          }
        }
        if (request.body.trim()) yield* write(target, `${url}/notes`, 'POST', { body: request.body })
        // The sha makes GitLab refuse an approval of a head that moved since the review was written.
        if (request.verdict === 'approve') yield* write(target, `${url}/approve`, 'POST', { sha: request.headRevision })
      }),
      // Both endpoints are scoped to the merge request, so a thread from elsewhere answers 404.
      reply: Effect.fn('GitLabPullRequests.reply')(function* (target, request) {
        yield* write(
          target,
          `${mergeRequestUrl(target, request.number)}/discussions/${encodeURIComponent(request.threadId)}/notes`,
          'POST',
          { body: request.body },
        )
      }),
      resolveThread: Effect.fn('GitLabPullRequests.resolveThread')(function* (target, request) {
        yield* write(
          target,
          `${mergeRequestUrl(target, request.number)}/discussions/${encodeURIComponent(request.threadId)}`,
          'PUT',
          { resolved: request.resolved },
        )
      }),
      action: Effect.fn('GitLabPullRequests.action')(function* (target, request) {
        const url = mergeRequestUrl(target, request.number)
        switch (request.action) {
          case 'close':
          case 'reopen':
            yield* write(target, url, 'PUT', { state_event: request.action })
            return
          case 'ready':
          case 'draft':
            yield* updateDraft(target, request.number, request.action === 'draft')
            return
          case 'update-branch':
            yield* write(target, `${url}/rebase`, 'PUT')
            return
          case 'merge': {
            const method = request.mergeMethod ?? 'squash'
            if (method === 'rebase') return yield* forgeFailure('unsupported')
            if (!request.headRevision) return yield* forgeFailure('invalid-request')
            const response = yield* call(target, `${url}/merge`, {
              method: 'PUT',
              write: true,
              body: { sha: request.headRevision, squash: method === 'squash' },
              accepted: [405, 406],
            })
            // 405 and 406: not mergeable now (draft, conflicts, pipeline, approvals); 409: the head moved.
            if (response.status === 405 || response.status === 406) return yield* forgeFailure('conflict')
            return
          }
        }
      }),
      update: Effect.fn('GitLabPullRequests.update')(function* (target, request) {
        const changes: Record<string, unknown> = {}
        if (request.title !== undefined) changes.title = request.title
        if (request.body !== undefined) changes.description = request.body
        if (request.addLabels?.length) changes.add_labels = request.addLabels.join(',')
        if (request.removeLabels?.length) changes.remove_labels = request.removeLabels.join(',')
        if (request.addReviewers?.length || request.removeReviewers?.length) {
          const current = yield* loadDetail(target, request.number)
          const ids = new Set((current.reviewers ?? []).flatMap(person => (person.id === undefined ? [] : [person.id])))
          const known = new Map(
            (current.reviewers ?? []).flatMap(person =>
              person.id === undefined ? [] : [[person.username.toLowerCase(), person.id] as const],
            ),
          )
          for (const username of request.removeReviewers ?? []) {
            const id = known.get(username.toLowerCase())
            if (id !== undefined) ids.delete(id)
          }
          for (const username of request.addReviewers ?? []) ids.add(yield* userId(target, username))
          // GitLab replaces the reviewer list wholesale.
          changes.reviewer_ids = [...ids]
        }
        if (Object.keys(changes).length === 0) return yield* forgeFailure('invalid-request')
        yield* write(target, mergeRequestUrl(target, request.number), 'PUT', changes)
      }),
      create: Effect.fn('GitLabPullRequests.create')(function* (target, request) {
        // The router does not pass the current branch, and GitLab needs the source branch named.
        if (!request.head) return yield* forgeFailure('invalid-request')
        const response = yield* write(target, `${projectUrl(target)}/merge_requests`, 'POST', {
          source_branch: request.head,
          target_branch: request.base,
          title: request.draft ? `Draft: ${request.title.replace(DRAFT_PREFIX, '')}` : request.title,
          description: request.body,
        })
        const created = yield* decodeForgeJson(createdSchema, response.text)
        if (!Number.isSafeInteger(created.iid) || created.iid < 1) return yield* forgeFailure('failed')
        return created.iid
      }),
    } satisfies ForgeAdapterWith<ForgeServices>)
  })

export const makeGitLabAdapter = makeGitLabAdapterWith(process.env)
