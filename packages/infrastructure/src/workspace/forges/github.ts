import type { ForgeTarget } from '@watchtower/core/ports/forge-pull-requests'
import type { WorkspacePullRequestError } from '@watchtower/core/ports/workspace-pull-requests'
import { PULL_REQUEST_DIFF_MAX_BYTES } from '@watchtower/shared/schemas/workspace-pull-requests'
import * as Cache from 'effect/Cache'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Redacted from 'effect/Redacted'
import * as Schema from 'effect/Schema'

import {
  GH_DETAIL_FIELDS,
  GH_SUMMARY_FIELDS,
  ghChecksSchema,
  ghDetailSchema,
  ghFilePatchesSchema,
  ghMutationSchema,
  ghRepositorySchema,
  ghSummarySchema,
  ghThreadOwnerSchema,
  ghThreadsSchema,
  normalizeSummary,
  REVIEW_THREADS_QUERY,
  THREAD_OWNER_QUERY,
} from '../pull-requests-codecs.js'
import { bindForgeAdapter, type ForgeAdapterWith, type ForgeServices } from './adapter.js'
import { boundedPatch, clip, decodeForgeJson, forgeFailure, runForgeCommand, withBodyFile } from './process.js'

const FILE_PAGES = 30
const TOKEN_TTL = Duration.minutes(5)

/** What `gh` printed when a call failed, read only to choose a failure code. */
export function classifyGhFailure(stderr: string): WorkspacePullRequestError['code'] {
  if (/gh auth login|not logged in|authentication required|HTTP 401|Bad credentials|no oauth token/i.test(stderr))
    return 'unauthenticated'
  if (/Could not resolve to a|HTTP 404|no pull requests? found|not found/i.test(stderr)) return 'not-found'
  if (/HTTP 409|HTTP 422|not mergeable|Head branch was modified|head commit/i.test(stderr)) return 'conflict'
  if (/HTTP 5\d\d|timed out|connection/i.test(stderr)) return 'unavailable'
  return 'failed'
}

/**
 * GitHub through the user's gh CLI (github.com and GitHub Enterprise hosts). A token saved in Settings wins over
 * GH_TOKEN and the gh login; otherwise the account chosen for the host is used through `gh auth token --user`.
 */
export const makeGitHubAdapter = Effect.gen(function* () {
  const context = yield* Effect.context<ForgeServices>()
  const accountToken = yield* Cache.makeWith(
    (key: string) => {
      const [host = '', account = ''] = key.split('\0')
      return runForgeCommand('.', 'gh', ['auth', 'token', '--hostname', host, '--user', account], {
        // gh would answer with an environment token instead of the chosen account's.
        env: { GH_TOKEN: '', GITHUB_TOKEN: '', GH_ENTERPRISE_TOKEN: '', GITHUB_ENTERPRISE_TOKEN: '', GH_DEBUG: '' },
        classify: () => 'unauthenticated',
        timeout: Duration.seconds(10),
      }).pipe(Effect.map(output => Redacted.make(output.trim())))
    },
    { capacity: 32, timeToLive: exit => (Exit.isSuccess(exit) ? TOKEN_TTL : Duration.zero) },
  )

  const environment = Effect.fnUntraced(function* (target: ForgeTarget) {
    const base = {
      GH_REPO: undefined,
      GH_HOST: undefined,
      GH_FORCE_TTY: undefined,
      GH_DEBUG: '',
      GH_PROMPT_DISABLED: '1',
      GH_NO_UPDATE_NOTIFIER: '1',
    }
    const { token, account } = target.credentials
    const chosen =
      token ??
      (account
        ? yield* Cache.get(accountToken, `${target.host}\0${account}`).pipe(
            // A chosen account that gh no longer knows falls back to gh's active login.
            Effect.catch(() => Effect.succeed(null)),
          )
        : null)
    if (!chosen) return base
    const value = Redacted.value(chosen)
    if (!value) return base
    // gh reads GH_TOKEN for github.com and *.ghe.com, GH_ENTERPRISE_TOKEN for GitHub Enterprise Server.
    return { ...base, GH_TOKEN: value, GITHUB_TOKEN: value, GH_ENTERPRISE_TOKEN: value, GITHUB_ENTERPRISE_TOKEN: value }
  })

  const gh = Effect.fnUntraced(function* (target: ForgeTarget, args: readonly string[], accepted?: readonly number[]) {
    return yield* runForgeCommand(target.root, 'gh', args, {
      env: yield* environment(target),
      classify: classifyGhFailure,
      ...(accepted ? { accepted } : {}),
    })
  })
  const repoArgument = (target: ForgeTarget) => `${target.host}/${target.repository}`
  const api = Effect.fnUntraced(function* (target: ForgeTarget, endpoint: string, data?: unknown, method = 'POST') {
    const args = ['api', '--hostname', target.host, endpoint]
    if (data === undefined) return yield* gh(target, args)
    return yield* withBodyFile(JSON.stringify(data), file => gh(target, [...args, '--method', method, '--input', file]))
  })

  const files = Effect.fnUntraced(function* (target: ForgeTarget, number: number, changedFiles: number) {
    const pages = Math.min(FILE_PAGES, Math.max(1, Math.ceil(changedFiles / 100)))
    const results = yield* Effect.forEach(
      Array.from({ length: pages }, (_, index) => index + 1),
      page =>
        api(target, `repos/${target.repository}/pulls/${number}/files?per_page=100&page=${page}`).pipe(
          Effect.flatMap(raw => decodeForgeJson(ghFilePatchesSchema, raw)),
        ),
      { concurrency: 4 },
    )
    return results.flat().map(file => ({ path: file.filename, additions: file.additions, deletions: file.deletions }))
  })

  const detail = Effect.fn('GitHubPullRequests.detail')(function* (target: ForgeTarget, number: number) {
    const data = yield* decodeForgeJson(
      ghDetailSchema,
      yield* gh(target, ['pr', 'view', String(number), '--repo', repoArgument(target), '--json', GH_DETAIL_FIELDS]),
    )
    // gh returns at most 100 files; the REST listing reaches the rest.
    const listed = data.changedFiles > data.files.length ? yield* files(target, number, data.changedFiles) : data.files
    return {
      ...normalizeSummary(data),
      body: clip(data.body),
      headRevision: data.headRefOid,
      mergeable: data.mergeable,
      mergeStateStatus: data.mergeStateStatus,
      changedFiles: data.changedFiles,
      files: listed.slice(0, 3000),
      filesTruncated: listed.length < data.changedFiles,
      labels: data.labels.map(label => label.name),
      assignees: data.assignees.map(actor => actor.login),
      reviewers: data.reviewRequests.flatMap(actor =>
        actor.login || actor.name ? [actor.login ?? actor.name ?? ''] : [],
      ),
      comments: data.comments
        .slice(0, 100)
        .map(comment => ({ ...comment, body: clip(comment.body), author: comment.author?.login ?? null })),
      reviews: data.reviews
        .slice(0, 100)
        .map(review => ({ ...review, body: clip(review.body), author: review.author?.login ?? null })),
    }
  })

  const verifyThread = Effect.fnUntraced(function* (target: ForgeTarget, number: number, threadId: string) {
    const owner = yield* decodeForgeJson(
      ghThreadOwnerSchema,
      yield* api(target, 'graphql', { query: THREAD_OWNER_QUERY, variables: { id: threadId } }),
    )
    const pullRequest = owner.data.node?.pullRequest
    if (
      !pullRequest ||
      pullRequest.number !== number ||
      pullRequest.repository.nameWithOwner.toLowerCase() !== target.repository.toLowerCase()
    )
      return yield* forgeFailure('not-found')
  })

  return bindForgeAdapter(context, {
    kind: 'github',
    repository: Effect.fn('GitHubPullRequests.repository')(function* (target) {
      const repo = yield* decodeForgeJson(
        ghRepositorySchema,
        yield* gh(target, ['repo', 'view', repoArgument(target), '--json', 'nameWithOwner,url,defaultBranchRef']),
      )
      return { defaultBranch: repo.defaultBranchRef?.name ?? null }
    }),
    list: Effect.fn('GitHubPullRequests.list')(function* (target, request, currentBranch) {
      const args = [
        'pr',
        'list',
        '--repo',
        repoArgument(target),
        '--state',
        request.state ?? 'open',
        '--limit',
        '100',
        '--json',
        GH_SUMMARY_FIELDS,
      ]
      if (request.query) args.push('--search', request.query)
      if (request.currentBranchOnly && currentBranch) args.push('--head', currentBranch)
      const items = yield* decodeForgeJson(Schema.Array(ghSummarySchema), yield* gh(target, args))
      return { items: items.slice(0, 100).map(normalizeSummary), truncated: items.length >= 100 }
    }),
    detail,
    checks: Effect.fn('GitHubPullRequests.checks')(function* (target, number) {
      const items = yield* decodeForgeJson(
        ghChecksSchema,
        // Exit 8 means checks are pending; 1 with JSON output means some failed.
        yield* gh(
          target,
          ['pr', 'checks', String(number), '--repo', repoArgument(target), '--json', 'name,state,bucket,link,workflow'],
          [0, 1, 8],
        ).pipe(Effect.map(raw => raw.trim() || '[]')),
      )
      return {
        items: items.slice(0, 200).map(item => ({ ...item, link: item.link || null, workflow: item.workflow ?? '' })),
        truncated: items.length > 200,
      }
    }),
    diff: Effect.fn('GitHubPullRequests.diff')(function* (target, number, path) {
      if (path === undefined) {
        // The pull request's own diff against its merge base, not one patch per commit.
        const patch = yield* gh(target, [
          'pr',
          'diff',
          String(number),
          '--repo',
          repoArgument(target),
          '--color',
          'never',
        ])
        return { available: true, ...boundedPatch(patch, PULL_REQUEST_DIFF_MAX_BYTES) }
      }
      for (let page = 1; page <= FILE_PAGES; page += 1) {
        const listed = yield* decodeForgeJson(
          ghFilePatchesSchema,
          yield* api(target, `repos/${target.repository}/pulls/${number}/files?per_page=100&page=${page}`),
        )
        const file = listed.find(candidate => candidate.filename === path)
        if (file) {
          const bounded = boundedPatch(file.patch ?? '', PULL_REQUEST_DIFF_MAX_BYTES)
          const lines = (file.patch ?? '').split('\n')
          // GitHub omits or shortens the patch of a large file; the counts reveal it.
          const shortened =
            file.patch !== undefined &&
            (lines.filter(line => line.startsWith('+')).length !== file.additions ||
              lines.filter(line => line.startsWith('-')).length !== file.deletions)
          return {
            available: file.patch !== undefined,
            patch: bounded.patch,
            truncated: bounded.truncated || shortened,
          }
        }
        if (listed.length < 100) return yield* forgeFailure('not-found')
      }
      return yield* forgeFailure('output-limit')
    }),
    threads: Effect.fn('GitHubPullRequests.threads')(function* (target, number, cursor) {
      const [owner, name] = target.repository.split('/')
      const response = yield* decodeForgeJson(
        ghThreadsSchema,
        yield* api(target, 'graphql', {
          query: REVIEW_THREADS_QUERY,
          variables: { owner, name, number, cursor: cursor ?? null },
        }),
      )
      const threads = response.data.repository?.pullRequest?.reviewThreads
      if (!threads) return yield* forgeFailure('not-found')
      return {
        items: threads.nodes.map(thread => ({
          id: thread.id,
          path: thread.path,
          line: thread.line,
          resolved: thread.isResolved,
          commentsTruncated: thread.comments.pageInfo.hasNextPage,
          comments: thread.comments.nodes.map(comment => ({
            ...comment,
            body: clip(comment.body),
            author: comment.author?.login ?? null,
          })),
        })),
        nextCursor: threads.pageInfo.hasNextPage ? threads.pageInfo.endCursor : null,
      }
    }),
    comment: Effect.fn('GitHubPullRequests.comment')(function* (target, request) {
      yield* withBodyFile(request.body, file =>
        gh(target, ['pr', 'comment', String(request.number), '--repo', repoArgument(target), '--body-file', file]),
      )
    }),
    review: Effect.fn('GitHubPullRequests.review')(function* (target, request) {
      const events = { comment: 'COMMENT', approve: 'APPROVE', 'request-changes': 'REQUEST_CHANGES' } as const
      yield* api(target, `repos/${target.repository}/pulls/${request.number}/reviews`, {
        event: events[request.verdict],
        body: request.body,
        commit_id: request.headRevision,
        comments: request.comments ?? [],
      })
    }),
    reply: Effect.fn('GitHubPullRequests.reply')(function* (target, request) {
      yield* verifyThread(target, request.number, request.threadId)
      yield* decodeForgeJson(
        ghMutationSchema,
        yield* api(target, 'graphql', {
          query:
            'mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id}}}',
          variables: { id: request.threadId, body: request.body },
        }),
      )
    }),
    resolveThread: Effect.fn('GitHubPullRequests.resolveThread')(function* (target, request) {
      yield* verifyThread(target, request.number, request.threadId)
      const operation = request.resolved ? 'resolveReviewThread' : 'unresolveReviewThread'
      yield* decodeForgeJson(
        ghMutationSchema,
        yield* api(target, 'graphql', {
          query: `mutation($id:ID!){${operation}(input:{threadId:$id}){thread{id}}}`,
          variables: { id: request.threadId },
        }),
      )
    }),
    action: Effect.fn('GitHubPullRequests.action')(function* (target, request) {
      const common = [String(request.number), '--repo', repoArgument(target)]
      if (request.action === 'merge') {
        if (!request.headRevision) return yield* forgeFailure('invalid-request')
        yield* gh(target, [
          'pr',
          'merge',
          ...common,
          `--${request.mergeMethod ?? 'squash'}`,
          '--match-head-commit',
          request.headRevision,
        ])
      } else if (request.action === 'update-branch') yield* gh(target, ['pr', 'update-branch', ...common])
      else if (request.action === 'draft') yield* gh(target, ['pr', 'ready', ...common, '--undo'])
      else yield* gh(target, ['pr', request.action, ...common])
    }),
    update: Effect.fn('GitHubPullRequests.update')(function* (target, request) {
      const args = ['pr', 'edit', String(request.number), '--repo', repoArgument(target)]
      if (request.title !== undefined) args.push('--title', request.title)
      for (const [key, flag] of [
        ['addLabels', '--add-label'],
        ['removeLabels', '--remove-label'],
        ['addReviewers', '--add-reviewer'],
        ['removeReviewers', '--remove-reviewer'],
      ] as const) {
        for (const value of request[key] ?? []) args.push(flag, value)
      }
      if (request.body !== undefined)
        yield* withBodyFile(request.body, file => gh(target, [...args, '--body-file', file]))
      else if (args.length > 5) yield* gh(target, args)
      else return yield* forgeFailure('invalid-request')
    }),
    create: Effect.fn('GitHubPullRequests.create')(function* (target, request) {
      const args = ['pr', 'create', '--repo', repoArgument(target), '--title', request.title, '--base', request.base]
      if (request.head) args.push('--head', request.head)
      if (request.draft) args.push('--draft')
      const created = yield* withBodyFile(request.body, file => gh(target, [...args, '--body-file', file]))
      const number = Number(/\/pull\/(\d+)\s*$/.exec(created.trim())?.[1])
      if (!Number.isSafeInteger(number) || number < 1) return yield* forgeFailure('failed')
      return number
    }),
  } satisfies ForgeAdapterWith<ForgeServices>)
})
