import type { ForgeTarget } from '@watchtower/core/ports/forge-pull-requests'
import type { WorkspacePullRequestError } from '@watchtower/core/ports/workspace-pull-requests'
import { forgePullRequestUrl } from '@watchtower/shared/schemas/forges'
import {
  PULL_REQUEST_DIFF_MAX_BYTES,
  type WorkspacePullRequestSummary,
} from '@watchtower/shared/schemas/workspace-pull-requests'
import * as Cache from 'effect/Cache'
import * as Config from 'effect/Config'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Option from 'effect/Option'
import * as Redacted from 'effect/Redacted'
import * as Schema from 'effect/Schema'

import { bindForgeAdapter, type ForgeAdapterWith, type ForgeServices } from './adapter.js'
import { type ForgeAuthorization, forgeHttp, type ForgeHttpRequest } from './http.js'
import { boundedPatch, clip, decodeForgeJson, forgeFailure, runForgeCommand } from './process.js'

const API_VERSION = '7.1'
/** Policy evaluations are only published as a preview resource. */
const POLICY_API_VERSION = '7.1-preview.1'
/** The resource the Azure CLI issues Azure DevOps access tokens for. */
const AZURE_DEVOPS_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798'
const CLI_TOKEN_TTL = Duration.minutes(5)
const LIST_LIMIT = 100
const FILE_LIMIT = 3000
const CHANGES_PAGE = 1000
const DIFF_MAX_LINES = 20_000
const DIFF_MAX_EDITS = 2_000
const DIFF_CONTEXT = 3
const BUILD_POLICY_TYPE = '0609b952-1397-4640-95ec-e00a01b2c241'

const optional = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema))
const commitSchema = optional(Schema.Struct({ commitId: optional(Schema.String) }))
const identitySchema = Schema.Struct({
  id: optional(Schema.String),
  displayName: optional(Schema.String),
  uniqueName: optional(Schema.String),
})
type AzureIdentity = Schema.Schema.Type<typeof identitySchema>
const reviewerSchema = Schema.Struct({ ...identitySchema.fields, vote: optional(Schema.Number) })
const labelSchema = Schema.Struct({ name: optional(Schema.String), active: optional(Schema.Boolean) })
const pullRequestSchema = Schema.Struct({
  pullRequestId: Schema.Number,
  title: Schema.String,
  description: optional(Schema.String),
  status: optional(Schema.String),
  isDraft: optional(Schema.Boolean),
  createdBy: optional(identitySchema),
  creationDate: optional(Schema.String),
  closedDate: optional(Schema.String),
  sourceRefName: Schema.String,
  targetRefName: Schema.String,
  mergeStatus: optional(Schema.String),
  reviewers: optional(Schema.Array(reviewerSchema)),
  lastMergeSourceCommit: commitSchema,
  lastMergeTargetCommit: commitSchema,
  repository: optional(Schema.Struct({ project: optional(Schema.Struct({ id: optional(Schema.String) })) })),
})
type AzurePullRequest = Schema.Schema.Type<typeof pullRequestSchema>
const page = <S extends Schema.Top>(item: S) => Schema.Struct({ value: Schema.Array(item) })
const repositorySchema = Schema.Struct({ defaultBranch: optional(Schema.String) })
const iterationSchema = Schema.Struct({
  id: Schema.Number,
  sourceRefCommit: commitSchema,
  commonRefCommit: commitSchema,
})
const changesSchema = Schema.Struct({
  changeEntries: Schema.Array(
    Schema.Struct({
      changeType: optional(Schema.String),
      sourceServerItem: optional(Schema.String),
      originalPath: optional(Schema.String),
      item: optional(
        Schema.Struct({
          path: optional(Schema.String),
          isFolder: optional(Schema.Boolean),
          gitObjectType: optional(Schema.String),
        }),
      ),
    }),
  ),
  nextSkip: optional(Schema.Number),
})
const positionSchema = optional(Schema.Struct({ line: optional(Schema.Number) }))
const commentSchema = Schema.Struct({
  id: Schema.Number,
  content: optional(Schema.String),
  author: optional(identitySchema),
  publishedDate: optional(Schema.String),
  isDeleted: optional(Schema.Boolean),
  commentType: optional(Schema.Union([Schema.String, Schema.Number])),
})
type AzureComment = Schema.Schema.Type<typeof commentSchema>
const threadSchema = Schema.Struct({
  id: Schema.Number,
  status: optional(Schema.Union([Schema.String, Schema.Number])),
  isDeleted: optional(Schema.Boolean),
  threadContext: optional(
    Schema.Struct({ filePath: optional(Schema.String), rightFileStart: positionSchema, leftFileStart: positionSchema }),
  ),
  comments: optional(Schema.Array(commentSchema)),
})
type AzureThread = Schema.Schema.Type<typeof threadSchema>
const statusSchema = Schema.Struct({
  id: optional(Schema.Number),
  state: optional(Schema.String),
  targetUrl: optional(Schema.String),
  context: optional(Schema.Struct({ name: optional(Schema.String), genre: optional(Schema.String) })),
})
type AzureStatus = Schema.Schema.Type<typeof statusSchema>
const policyEvaluationSchema = Schema.Struct({
  status: optional(Schema.String),
  context: optional(Schema.Struct({ buildId: optional(Schema.Number), buildDefinitionName: optional(Schema.String) })),
  configuration: optional(
    Schema.Struct({
      isEnabled: optional(Schema.Boolean),
      isDeleted: optional(Schema.Boolean),
      type: optional(Schema.Struct({ id: optional(Schema.String), displayName: optional(Schema.String) })),
      settings: optional(Schema.Struct({ displayName: optional(Schema.String) })),
    }),
  ),
})
const itemSchema = Schema.Struct({
  content: optional(Schema.String),
  contentMetadata: optional(Schema.Struct({ isBinary: optional(Schema.Boolean) })),
})
const connectionSchema = Schema.Struct({ authenticatedUser: Schema.Struct({ id: Schema.String }) })
const propertySchema = optional(Schema.Struct({ $value: optional(Schema.String) }))
const identitiesSchema = page(
  Schema.Struct({
    id: Schema.String,
    providerDisplayName: optional(Schema.String),
    properties: optional(Schema.Struct({ Account: propertySchema, Mail: propertySchema })),
  }),
)
const createdSchema = Schema.Struct({ pullRequestId: Schema.Number })

type Request = Omit<ForgeHttpRequest, 'authorization'>
type Unavailable = { readonly available: false; readonly patch: ''; readonly truncated: boolean }

/** The organization, project and repository of `target.repository` (`organization/project/_git/repository`). */
export function azureRepositoryLocation(repository: string) {
  const [organization, project, marker, name, ...rest] = repository.split('/')
  if (!organization || !project || marker !== '_git' || !name || rest.length > 0) return null
  return { organization, project, repository: name }
}

const short = (value: string | null | undefined) => clip(value ?? '', 4096)
const repositoryPath = (value: string | null | undefined) => (value ?? '').replace(/^\/+/, '')
const stripHeads = (ref: string) => ref.replace(/^refs\/heads\//, '')
const login = (identity: AzureIdentity | null | undefined) => {
  const name = identity?.uniqueName?.trim() || identity?.displayName?.trim()
  return name ? short(name) : null
}
const webLink = (value: string | null | undefined) => (value && /^https?:\/\//i.test(value) ? clip(value, 8192) : null)
const isRevision = (value: string | null | undefined): value is string => !!value && /^[a-f0-9]{7,64}$/i.test(value)

function pullRequestState(status: string | null | undefined): WorkspacePullRequestSummary['state'] {
  const normalized = status?.toLowerCase()
  return normalized === 'completed' ? 'merged' : normalized === 'abandoned' ? 'closed' : 'open'
}

/** Azure votes: 10 approved, 5 approved with suggestions, 0 none, -5 waiting for the author, -10 rejected. */
function voteState(vote: number): string {
  if (vote >= 10) return 'APPROVED'
  if (vote > 0) return 'APPROVED_WITH_SUGGESTIONS'
  if (vote <= -10) return 'CHANGES_REQUESTED'
  if (vote < 0) return 'WAITING_FOR_AUTHOR'
  return 'PENDING'
}

function reviewDecision(pullRequest: AzurePullRequest): string {
  const votes = (pullRequest.reviewers ?? []).map(reviewer => reviewer.vote ?? 0)
  if (votes.some(vote => vote < 0)) return 'CHANGES_REQUESTED'
  if (votes.some(vote => vote > 0)) return 'APPROVED'
  return votes.length > 0 ? 'REVIEW_REQUIRED' : ''
}

/** Thread statuses by name or number: 2 fixed, 3 won't fix, 4 closed, 5 by design. */
const RESOLVED_THREAD = new Set(['fixed', 'wontfix', 'closed', 'bydesign', '2', '3', '4', '5'])
const isSystemComment = (comment: AzureComment) =>
  String(comment.commentType ?? 'text').toLowerCase() === 'system' || comment.commentType === 3
const visibleComments = (thread: AzureThread) =>
  (thread.comments ?? []).filter(comment => !comment.isDeleted && !isSystemComment(comment) && comment.content?.trim())

function statusBucket(state: string): string {
  if (state === 'succeeded') return 'pass'
  if (state === 'failed' || state === 'error') return 'fail'
  if (state === 'notapplicable') return 'skipping'
  return 'pending'
}

function policyBucket(state: string): string {
  if (state === 'approved') return 'pass'
  if (state === 'rejected' || state === 'broken') return 'fail'
  if (state === 'notapplicable') return 'skipping'
  return 'pending'
}

function mergeStateStatus(pullRequest: AzurePullRequest, decision: string): string {
  const mergeStatus = pullRequest.mergeStatus?.toLowerCase()
  if (pullRequestState(pullRequest.status) !== 'open') return 'UNKNOWN'
  if (pullRequest.isDraft) return 'DRAFT'
  if (mergeStatus === 'conflicts') return 'DIRTY'
  if (mergeStatus === 'rejectedbypolicy' || mergeStatus === 'failure' || decision === 'CHANGES_REQUESTED')
    return 'BLOCKED'
  return mergeStatus === 'succeeded' ? 'CLEAN' : 'UNKNOWN'
}

// Azure has no patch API, so one file's patch is computed here from its two revisions.

interface Edit {
  readonly kind: ' ' | '-' | '+'
  readonly text: string
}

const contentLines = (contents: string) => {
  if (contents === '') return []
  const lines = contents.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  return lines
}

/** Myers' shortest line edit script, or null when the two sides differ by more than `maxEdits` lines. */
export function lineEdits(before: readonly string[], after: readonly string[], maxEdits: number): Edit[] | null {
  let prefix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix += 1
  let suffix = 0
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  )
    suffix += 1
  const a = before.slice(prefix, before.length - suffix)
  const b = after.slice(prefix, after.length - suffix)
  const n = a.length
  const m = b.length
  const limit = Math.min(n + m, maxEdits)
  const offset = limit + 1
  const v = new Int32Array(2 * limit + 3)
  const reach = (k: number) => v[offset + k] ?? 0
  // The furthest point on each diagonal after every round, kept only for the diagonals that round could reach.
  const trace: Int32Array[] = []
  let distance = -1
  for (let d = 0; d <= limit && distance < 0; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && reach(k - 1) < reach(k + 1)) ? reach(k + 1) : reach(k - 1) + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x += 1
        y += 1
      }
      v[offset + k] = x
      if (x >= n && y >= m) distance = d
    }
    trace.push(v.slice(offset - d, offset + d + 1))
  }
  if (distance < 0) return null
  const middle: Edit[] = []
  let x = n
  let y = m
  for (let d = distance; d > 0; d -= 1) {
    const previous = trace[d - 1]
    const at = (k: number) => previous?.[k + d - 1] ?? 0
    const k = x - y
    const previousK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1
    const previousX = at(previousK)
    const previousY = previousX - previousK
    while (x > previousX && y > previousY) {
      middle.push({ kind: ' ', text: a[x - 1] ?? '' })
      x -= 1
      y -= 1
    }
    if (previousK === k + 1) middle.push({ kind: '+', text: b[previousY] ?? '' })
    else middle.push({ kind: '-', text: a[previousX] ?? '' })
    x = previousX
    y = previousY
  }
  while (x > 0 && y > 0) {
    middle.push({ kind: ' ', text: a[x - 1] ?? '' })
    x -= 1
    y -= 1
  }
  const same = (text: string): Edit => ({ kind: ' ', text })
  return [...before.slice(0, prefix).map(same), ...middle.reverse(), ...before.slice(before.length - suffix).map(same)]
}

const hunkRange = (start: number, count: number) => (count === 0 ? `${start - 1},0` : `${start},${count}`)

/** Unified diff hunks with `context` unchanged lines around each change; nearby changes share a hunk. */
export function unifiedHunks(edits: readonly Edit[], context = DIFF_CONTEXT): string[] {
  const changed = edits.flatMap((edit, index) => (edit.kind === ' ' ? [] : [index]))
  const hunks: string[] = []
  let cursor = 0
  while (cursor < changed.length) {
    const first = changed[cursor] ?? 0
    let last = first
    while (cursor + 1 < changed.length && (changed[cursor + 1] ?? 0) - last <= context * 2 + 1) {
      cursor += 1
      last = changed[cursor] ?? last
    }
    cursor += 1
    const start = Math.max(0, first - context)
    const end = Math.min(edits.length, last + context + 1)
    let oldLine = 1
    let newLine = 1
    for (const edit of edits.slice(0, start)) {
      if (edit.kind !== '+') oldLine += 1
      if (edit.kind !== '-') newLine += 1
    }
    const slice = edits.slice(start, end)
    const oldCount = slice.filter(edit => edit.kind !== '+').length
    const newCount = slice.filter(edit => edit.kind !== '-').length
    hunks.push(
      [
        `@@ -${hunkRange(oldLine, oldCount)} +${hunkRange(newLine, newCount)} @@`,
        ...slice.map(edit => `${edit.kind}${edit.text}`),
      ].join('\n'),
    )
  }
  return hunks
}

/**
 * Azure DevOps Services pull requests over its REST API. A personal access token saved in Settings wins over
 * AZURE_DEVOPS_EXT_PAT; without either, the Azure CLI login supplies a short-lived access token.
 */
export const makeAzureDevOpsAdapter = Effect.gen(function* () {
  const context = yield* Effect.context<ForgeServices>()
  const environmentToken = yield* Config.Redacted('AZURE_DEVOPS_EXT_PAT').pipe(
    Config.option,
    Effect.map(Option.getOrNull),
    Effect.catch(() => Effect.succeed(null)),
  )
  const cliToken = yield* Cache.makeWith(
    (cli: 'az') =>
      runForgeCommand(
        '.',
        cli,
        ['account', 'get-access-token', '--resource', AZURE_DEVOPS_RESOURCE, '--query', 'accessToken', '-o', 'tsv'],
        { classify: () => 'unauthenticated', timeout: Duration.seconds(20) },
      ).pipe(
        Effect.flatMap(output =>
          output.trim() ? Effect.succeed(Redacted.make(output.trim())) : Effect.fail(forgeFailure('unauthenticated')),
        ),
        // No Azure CLI on PATH means no credentials reach Azure DevOps.
        Effect.mapError(error => (error.code === 'timeout' ? error : forgeFailure('unauthenticated'))),
      ),
    { capacity: 1, timeToLive: exit => (Exit.isSuccess(exit) ? CLI_TOKEN_TTL : Duration.zero) },
  )

  const authorization = Effect.fnUntraced(function* (
    target: ForgeTarget,
  ): Effect.fn.Return<ForgeAuthorization, WorkspacePullRequestError> {
    for (const token of [target.credentials.token, environmentToken]) {
      const value = token ? Redacted.value(token).trim() : ''
      // A personal access token travels as the password of a user with no name.
      if (value) return { _tag: 'basic', user: '', password: Redacted.make(value) }
    }
    return { _tag: 'bearer', token: yield* Cache.get(cliToken, 'az') }
  })

  const where = Effect.fnUntraced(function* (target: ForgeTarget) {
    const found = azureRepositoryLocation(target.repository)
    if (!found) return yield* forgeFailure('unsupported')
    return {
      organization: encodeURIComponent(found.organization),
      project: encodeURIComponent(found.project),
      repository: encodeURIComponent(found.repository),
    }
  })

  const withVersion = (url: string, version = API_VERSION) =>
    `${url}${url.includes('?') ? '&' : '?'}api-version=${version}`

  /** One authorized call. Azure answers a rejected token with a 203 sign-in page instead of a 401. */
  const call = Effect.fnUntraced(function* (target: ForgeTarget, request: Request) {
    const response = yield* forgeHttp({ ...request, authorization: yield* authorization(target) })
    if (response.status === 203) return yield* forgeFailure('unauthenticated')
    return response
  })
  const json = <S extends Schema.Top>(schema: S, target: ForgeTarget, request: Request) =>
    Effect.flatMap(call(target, request), response => decodeForgeJson(schema, response.text))

  const repositoryUrl = Effect.fnUntraced(function* (target: ForgeTarget, path: string) {
    const { organization, project, repository } = yield* where(target)
    return withVersion(`https://dev.azure.com/${organization}/${project}/_apis/git/repositories/${repository}${path}`)
  })
  const get = <S extends Schema.Top>(target: ForgeTarget, schema: S, path: string) =>
    Effect.flatMap(repositoryUrl(target, path), url => json(schema, target, { url }))
  const send = (target: ForgeTarget, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) =>
    Effect.flatMap(repositoryUrl(target, path), url =>
      call(target, { method, url, ...(body === undefined ? {} : { body }) }),
    )

  const summary = (target: ForgeTarget, pullRequest: AzurePullRequest): WorkspacePullRequestSummary => ({
    number: pullRequest.pullRequestId,
    title: short(pullRequest.title),
    url: forgePullRequestUrl(target, pullRequest.pullRequestId),
    state: pullRequestState(pullRequest.status),
    isDraft: pullRequest.isDraft === true,
    author: login(pullRequest.createdBy),
    headRefName: short(stripHeads(pullRequest.sourceRefName)),
    baseRefName: short(stripHeads(pullRequest.targetRefName)),
    // Azure keeps no last-updated time; closing is the latest moment it records.
    updatedAt: short(pullRequest.closedDate ?? pullRequest.creationDate),
    additions: 0,
    deletions: 0,
    reviewDecision: reviewDecision(pullRequest),
  })

  const comments = (target: ForgeTarget, number: number, thread: AzureThread) =>
    visibleComments(thread).map(comment => ({
      id: `${thread.id}-${comment.id}`,
      author: login(comment.author),
      body: clip(comment.content ?? ''),
      url: `${forgePullRequestUrl(target, number)}?discussionId=${thread.id}`,
      createdAt: short(comment.publishedDate),
    }))

  const pullRequest = (target: ForgeTarget, number: number) => get(target, pullRequestSchema, `/pullrequests/${number}`)
  const lastIteration = (target: ForgeTarget, number: number) =>
    get(target, page(iterationSchema), `/pullrequests/${number}/iterations`).pipe(
      Effect.map(iterations => iterations.value.toSorted((left, right) => left.id - right.id).at(-1) ?? null),
    )
  const threadsOf = (target: ForgeTarget, number: number) =>
    get(target, page(threadSchema), `/pullrequests/${number}/threads`).pipe(
      Effect.map(threads => threads.value.filter(thread => !thread.isDeleted)),
    )

  /** The files an iteration changed against the merge base, each with the path it had before a rename. */
  const changes = Effect.fnUntraced(function* (target: ForgeTarget, number: number, iteration: number) {
    const files: { path: string; originalPath: string; changeType: string }[] = []
    let skip = 0
    for (;;) {
      const answer = yield* get(
        target,
        changesSchema,
        `/pullrequests/${number}/iterations/${iteration}/changes?$top=${CHANGES_PAGE}&$skip=${skip}`,
      )
      for (const entry of answer.changeEntries) {
        if (entry.item?.isFolder || (entry.item?.gitObjectType ?? 'blob').toLowerCase() !== 'blob') continue
        const changeType = (entry.changeType ?? '').toLowerCase()
        const source = repositoryPath(entry.sourceServerItem ?? entry.originalPath)
        // A deleted file has no item path; only its source names it.
        const path = repositoryPath(entry.item?.path) || (changeType.includes('delete') ? source : '')
        if (path) files.push({ path, originalPath: source || path, changeType })
      }
      const next = answer.nextSkip ?? 0
      if (next <= skip || answer.changeEntries.length === 0) return { files, truncated: false }
      if (files.length >= FILE_LIMIT) return { files, truncated: true }
      skip = next
    }
  })

  const ownedThread = Effect.fnUntraced(function* (target: ForgeTarget, number: number, threadId: string) {
    const id = Number(threadId)
    if (!/^\d+$/.test(threadId) || !Number.isSafeInteger(id)) return yield* forgeFailure('not-found')
    // The route is scoped to the pull request, so another pull request's thread is a 404.
    const thread = yield* get(target, threadSchema, `/pullrequests/${number}/threads/${id}`)
    if (thread.isDeleted) return yield* forgeFailure('not-found')
    return thread
  })

  // Comment type 1 is text; thread status 1 is active and 2 is fixed.
  const textComment = (content: string, parentCommentId = 0) => ({ parentCommentId, content, commentType: 1 })

  const viewerId = Effect.fnUntraced(function* (target: ForgeTarget) {
    const { organization } = yield* where(target)
    // The location service answers without an api-version.
    const connection = yield* json(connectionSchema, target, {
      url: `https://dev.azure.com/${organization}/_apis/connectionData`,
    })
    return connection.authenticatedUser.id
  })

  const identityId = Effect.fnUntraced(function* (target: ForgeTarget, name: string) {
    const { organization } = yield* where(target)
    const found = yield* json(identitiesSchema, target, {
      url: withVersion(
        `https://vssps.dev.azure.com/${organization}/_apis/identities?searchFilter=General&filterValue=${encodeURIComponent(name)}&queryMembership=None`,
      ),
    })
    const wanted = name.toLowerCase()
    const exact = found.value.filter(identity =>
      [identity.providerDisplayName, identity.properties?.Account?.$value, identity.properties?.Mail?.$value].some(
        value => value?.toLowerCase() === wanted,
      ),
    )
    const match = exact.length === 1 ? exact[0] : found.value.length === 1 ? found.value[0] : undefined
    if (!match) return yield* forgeFailure('invalid-request')
    return match.id
  })

  const fileContent = Effect.fnUntraced(function* (target: ForgeTarget, path: string, commit: string) {
    const url = yield* repositoryUrl(
      target,
      `/items?path=${encodeURIComponent(`/${path}`)}&versionDescriptor.version=${commit}&versionDescriptor.versionType=commit&includeContent=true&includeContentMetadata=true&$format=json`,
    )
    const response = yield* call(target, { url, accepted: [404] })
    if (response.status === 404) return { text: '', binary: false }
    const item = yield* decodeForgeJson(itemSchema, response.text)
    const text = item.content ?? ''
    return { text, binary: item.contentMetadata?.isBinary === true || text.includes('\0') }
  })

  const policyChecks = Effect.fnUntraced(function* (target: ForgeTarget, number: number) {
    const { organization, project } = yield* where(target)
    const projectId = (yield* pullRequest(target, number)).repository?.project?.id
    if (!projectId) return []
    const artifact = encodeURIComponent(`vstfs:///CodeReview/CodeReviewId/${projectId}/${number}`)
    const evaluations = yield* json(page(policyEvaluationSchema), target, {
      url: withVersion(
        `https://dev.azure.com/${organization}/${project}/_apis/policy/evaluations?artifactId=${artifact}`,
        POLICY_API_VERSION,
      ),
    })
    return evaluations.value.flatMap(evaluation => {
      const configuration = evaluation.configuration
      if (
        configuration?.type?.id?.toLowerCase() !== BUILD_POLICY_TYPE ||
        configuration.isEnabled === false ||
        configuration.isDeleted
      )
        return []
      const buildId = evaluation.context?.buildId
      return [
        {
          name: short(
            configuration.settings?.displayName ||
              evaluation.context?.buildDefinitionName ||
              configuration.type.displayName ||
              'Build',
          ),
          state: short((evaluation.status ?? 'queued').toUpperCase()),
          bucket: policyBucket((evaluation.status ?? '').toLowerCase()),
          link:
            typeof buildId === 'number'
              ? `https://dev.azure.com/${organization}/${project}/_build/results?buildId=${buildId}`
              : null,
          workflow: short(configuration.type.displayName),
        },
      ]
    })
  })

  return bindForgeAdapter(context, {
    kind: 'azure-devops',
    repository: Effect.fn('AzureDevOpsPullRequests.repository')(function* (target) {
      const repository = yield* get(target, repositorySchema, '')
      return { defaultBranch: repository.defaultBranch ? short(stripHeads(repository.defaultBranch)) : null }
    }),
    list: Effect.fn('AzureDevOpsPullRequests.list')(function* (target, request, currentBranch) {
      const status = { open: 'active', merged: 'completed', closed: 'abandoned', all: 'all' }[request.state ?? 'open']
      const query = [`searchCriteria.status=${status}`, `$top=${LIST_LIMIT}`]
      if (request.currentBranchOnly && currentBranch)
        query.push(`searchCriteria.sourceRefName=${encodeURIComponent(`refs/heads/${currentBranch}`)}`)
      const listed = yield* get(target, page(pullRequestSchema), `/pullrequests?${query.join('&')}`)
      // Azure has no text search on pull requests.
      const needle = request.query?.trim().toLowerCase()
      const items = listed.value
        .filter(item => !needle || item.title.toLowerCase().includes(needle) || `#${item.pullRequestId}` === needle)
        .map(item => summary(target, item))
      return { items: items.slice(0, LIST_LIMIT), truncated: listed.value.length >= LIST_LIMIT }
    }),
    detail: Effect.fn('AzureDevOpsPullRequests.detail')(function* (target, number) {
      const [data, iteration, threads, labels] = yield* Effect.all(
        [
          pullRequest(target, number),
          lastIteration(target, number),
          threadsOf(target, number),
          get(target, page(labelSchema), `/pullrequests/${number}/labels`),
        ],
        { concurrency: 4 },
      )
      const headRevision = data.lastMergeSourceCommit?.commitId ?? iteration?.sourceRefCommit?.commitId
      if (!isRevision(headRevision)) return yield* forgeFailure('failed')
      const listed = iteration ? yield* changes(target, number, iteration.id) : { files: [], truncated: false }
      const mergeStatus = data.mergeStatus?.toLowerCase()
      const base = summary(target, data)
      return {
        ...base,
        body: clip(data.description ?? ''),
        headRevision,
        mergeable: mergeStatus === 'succeeded' ? 'MERGEABLE' : mergeStatus === 'conflicts' ? 'CONFLICTING' : 'UNKNOWN',
        mergeStateStatus: mergeStateStatus(data, base.reviewDecision),
        changedFiles: listed.files.length,
        // Azure reports no line counts per file.
        files: listed.files.slice(0, FILE_LIMIT).map(file => ({ path: short(file.path), additions: 0, deletions: 0 })),
        filesTruncated: listed.truncated || listed.files.length > FILE_LIMIT,
        labels: labels.value.flatMap(label => (label.active !== false && label.name ? [short(label.name)] : [])),
        assignees: [],
        reviewers: (data.reviewers ?? []).flatMap(reviewer => {
          const name = login(reviewer)
          return name ? [name] : []
        }),
        comments: threads
          .filter(thread => !thread.threadContext?.filePath)
          .flatMap(thread => comments(target, number, thread))
          .slice(0, 100),
        reviews: (data.reviewers ?? [])
          .flatMap(reviewer => ((reviewer.vote ?? 0) !== 0 && reviewer.id ? [{ ...reviewer, id: reviewer.id }] : []))
          .slice(0, 100)
          .map(reviewer => ({
            id: clip(reviewer.id, 512),
            author: login(reviewer),
            body: '',
            state: voteState(reviewer.vote ?? 0),
            submittedAt: null,
          })),
      }
    }),
    checks: Effect.fn('AzureDevOpsPullRequests.checks')(function* (target, number) {
      const statuses = yield* get(target, page(statusSchema), `/pullrequests/${number}/statuses`)
      // Each push can post the same status again; the latest one per context stands.
      const latest = new Map<string, AzureStatus>()
      for (const status of statuses.value.toSorted((left, right) => (left.id ?? 0) - (right.id ?? 0))) {
        const name = [status.context?.genre, status.context?.name].filter(Boolean).join('/')
        if (name) latest.set(name, status)
      }
      // Build validation policies are where most pipelines report; a project without access to them still shows statuses.
      const policies = yield* policyChecks(target, number).pipe(
        Effect.catch(error => (error.code === 'unauthenticated' ? Effect.fail(error) : Effect.succeed([]))),
      )
      const items = [
        ...[...latest].map(([name, status]) => ({
          name: short(name),
          state: short((status.state ?? 'pending').toUpperCase()),
          bucket: statusBucket((status.state ?? '').toLowerCase()),
          link: webLink(status.targetUrl),
          workflow: short(status.context?.genre),
        })),
        ...policies,
      ]
      return { items: items.slice(0, 200), truncated: items.length > 200 }
    }),
    diff: Effect.fn('AzureDevOpsPullRequests.diff')(function* (target, number, path) {
      const unavailable = (truncated: boolean): Unavailable => ({ available: false, patch: '', truncated })
      // Azure offers no patch for a whole pull request.
      if (path === undefined) return unavailable(false)
      const [data, iteration] = yield* Effect.all([pullRequest(target, number), lastIteration(target, number)], {
        concurrency: 2,
      })
      const head = iteration?.sourceRefCommit?.commitId ?? data.lastMergeSourceCommit?.commitId
      const base = iteration?.commonRefCommit?.commitId ?? data.lastMergeTargetCommit?.commitId
      if (!iteration || !isRevision(head) || !isRevision(base)) return unavailable(false)
      const listed = yield* changes(target, number, iteration.id)
      const change =
        listed.files.find(file => file.path === path) ?? listed.files.find(file => file.originalPath === path)
      if (!change) return yield* forgeFailure(listed.truncated ? 'output-limit' : 'not-found')
      const added = change.changeType.includes('add')
      const deleted = change.changeType.includes('delete')
      const empty = Effect.succeed({ text: '', binary: false })
      const read = (filePath: string, commit: string) =>
        fileContent(target, filePath, commit).pipe(
          Effect.catch(error => (error.code === 'output-limit' ? Effect.succeed(null) : Effect.fail(error))),
        )
      const [before, after] = yield* Effect.all(
        [added ? empty : read(change.originalPath, base), deleted ? empty : read(change.path, head)],
        { concurrency: 2 },
      )
      if (!before || !after) return unavailable(true)
      if (before.binary || after.binary) return unavailable(false)
      const oldLines = contentLines(before.text)
      const newLines = contentLines(after.text)
      if (oldLines.length > DIFF_MAX_LINES || newLines.length > DIFF_MAX_LINES) return unavailable(true)
      const edits = lineEdits(oldLines, newLines, DIFF_MAX_EDITS)
      if (!edits) return unavailable(true)
      const oldName = `a/${change.originalPath}`
      const newName = `b/${change.path}`
      const patch = [
        `diff --git ${oldName} ${newName}`,
        `--- ${added ? '/dev/null' : oldName}`,
        `+++ ${deleted ? '/dev/null' : newName}`,
        ...unifiedHunks(edits),
      ].join('\n')
      return { available: true, ...boundedPatch(patch, PULL_REQUEST_DIFF_MAX_BYTES) }
    }),
    threads: Effect.fn('AzureDevOpsPullRequests.threads')(function* (target, number) {
      const threads = yield* threadsOf(target, number)
      return {
        items: threads.flatMap(thread => {
          const filePath = repositoryPath(thread.threadContext?.filePath)
          const listed = comments(target, number, thread)
          if (!filePath || listed.length === 0) return []
          const line = thread.threadContext?.rightFileStart?.line ?? thread.threadContext?.leftFileStart?.line
          return [
            {
              id: String(thread.id),
              path: short(filePath),
              line: typeof line === 'number' && Number.isSafeInteger(line) && line >= 0 ? line : null,
              resolved: RESOLVED_THREAD.has(String(thread.status ?? 'active').toLowerCase()),
              comments: listed.slice(0, 100),
              commentsTruncated: listed.length > 100,
            },
          ]
        }),
        nextCursor: null,
      }
    }),
    comment: Effect.fn('AzureDevOpsPullRequests.comment')(function* (target, request) {
      yield* send(target, 'POST', `/pullrequests/${request.number}/threads`, {
        comments: [textComment(request.body)],
        status: 1,
      })
    }),
    review: Effect.fn('AzureDevOpsPullRequests.review')(function* (target, request) {
      const vote = { comment: null, approve: 10, 'request-changes': -10 }[request.verdict]
      const reviewer = vote === null ? null : yield* viewerId(target)
      const inline = request.comments ?? []
      const iteration = inline.length > 0 ? yield* lastIteration(target, request.number) : null
      const threads = `/pullrequests/${request.number}/threads`
      if (request.body.trim())
        yield* send(target, 'POST', threads, { comments: [textComment(request.body)], status: 1 })
      for (const comment of inline) {
        const position = { line: comment.line, offset: 1 }
        const threadContext =
          comment.side === 'LEFT'
            ? { filePath: `/${comment.path}`, leftFileStart: position, leftFileEnd: position }
            : { filePath: `/${comment.path}`, rightFileStart: position, rightFileEnd: position }
        yield* send(target, 'POST', threads, {
          comments: [textComment(comment.body)],
          status: 1,
          threadContext,
          ...(iteration
            ? {
                pullRequestThreadContext: {
                  iterationContext: { firstComparingIteration: 1, secondComparingIteration: iteration.id },
                },
              }
            : {}),
        })
      }
      if (reviewer !== null && vote !== null)
        yield* send(target, 'PUT', `/pullrequests/${request.number}/reviewers/${encodeURIComponent(reviewer)}`, {
          vote,
        })
    }),
    reply: Effect.fn('AzureDevOpsPullRequests.reply')(function* (target, request) {
      const thread = yield* ownedThread(target, request.number, request.threadId)
      const parent = thread.comments?.find(comment => !comment.isDeleted)?.id ?? 0
      yield* send(
        target,
        'POST',
        `/pullrequests/${request.number}/threads/${thread.id}/comments`,
        textComment(request.body, parent),
      )
    }),
    resolveThread: Effect.fn('AzureDevOpsPullRequests.resolveThread')(function* (target, request) {
      const thread = yield* ownedThread(target, request.number, request.threadId)
      yield* send(target, 'PATCH', `/pullrequests/${request.number}/threads/${thread.id}`, {
        status: request.resolved ? 2 : 1,
      })
    }),
    action: Effect.fn('AzureDevOpsPullRequests.action')(function* (target, request) {
      const path = `/pullrequests/${request.number}`
      const update = (body: unknown) => send(target, 'PATCH', path, body).pipe(Effect.asVoid)
      switch (request.action) {
        case 'close':
          return yield* update({ status: 'abandoned' })
        case 'reopen':
          return yield* update({ status: 'active' })
        case 'ready':
          return yield* update({ isDraft: false })
        case 'draft':
          return yield* update({ isDraft: true })
        case 'merge': {
          if (!request.headRevision) return yield* forgeFailure('invalid-request')
          const strategies = { merge: 'noFastForward', squash: 'squash', rebase: 'rebase' } as const
          return yield* update({
            status: 'completed',
            // Azure refuses to complete when the source branch has moved past this commit.
            lastMergeSourceCommit: { commitId: request.headRevision },
            completionOptions: { mergeStrategy: strategies[request.mergeMethod ?? 'squash'] },
          })
        }
        case 'update-branch':
          return yield* forgeFailure('unsupported')
      }
    }),
    update: Effect.fn('AzureDevOpsPullRequests.update')(function* (target, request) {
      const path = `/pullrequests/${request.number}`
      const removeReviewers = request.removeReviewers ?? []
      // Every reviewer is resolved before anything changes, so an unknown name changes nothing.
      const current = removeReviewers.length > 0 ? yield* pullRequest(target, request.number) : null
      const removals = yield* Effect.forEach(removeReviewers, name => {
        const wanted = name.toLowerCase()
        const reviewer = current?.reviewers?.find(candidate =>
          [candidate.uniqueName, candidate.displayName].some(value => value?.toLowerCase() === wanted),
        )
        return reviewer?.id ? Effect.succeed(reviewer.id) : Effect.fail(forgeFailure('invalid-request'))
      })
      const additions = yield* Effect.forEach(request.addReviewers ?? [], name => identityId(target, name))
      const fields = {
        ...(request.title === undefined ? {} : { title: request.title }),
        ...(request.body === undefined ? {} : { description: request.body }),
      }
      if (Object.keys(fields).length > 0) yield* send(target, 'PATCH', path, fields)
      for (const name of request.addLabels ?? []) yield* send(target, 'POST', `${path}/labels`, { name })
      for (const name of request.removeLabels ?? [])
        yield* send(target, 'DELETE', `${path}/labels/${encodeURIComponent(name)}`)
      for (const id of additions) yield* send(target, 'PUT', `${path}/reviewers/${encodeURIComponent(id)}`, { vote: 0 })
      for (const id of removals) yield* send(target, 'DELETE', `${path}/reviewers/${encodeURIComponent(id)}`)
    }),
    create: Effect.fn('AzureDevOpsPullRequests.create')(function* (target, request) {
      if (!request.head) return yield* forgeFailure('invalid-request')
      const response = yield* send(target, 'POST', '/pullrequests', {
        sourceRefName: `refs/heads/${request.head}`,
        targetRefName: `refs/heads/${request.base}`,
        title: request.title,
        description: request.body,
        isDraft: request.draft,
      })
      const created = yield* decodeForgeJson(createdSchema, response.text)
      if (!Number.isSafeInteger(created.pullRequestId) || created.pullRequestId < 1)
        return yield* forgeFailure('failed')
      return created.pullRequestId
    }),
  } satisfies ForgeAdapterWith<ForgeServices>)
})
