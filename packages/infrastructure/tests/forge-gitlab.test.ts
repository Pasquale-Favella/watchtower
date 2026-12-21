import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import type { ForgePullRequestAdapter, ForgeTarget } from '@watchtower/core/ports/forge-pull-requests'
import { CommandRunner } from '@watchtower/core/ports/process'
import { pullRequestChecksSchema, pullRequestThreadsSchema } from '@watchtower/shared/schemas/workspace-pull-requests'
import * as ConfigProvider from 'effect/ConfigProvider'
import * as Effect from 'effect/Effect'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import * as Layer from 'effect/Layer'
import * as Redacted from 'effect/Redacted'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { describe, expect, it } from 'vitest'

import { makeGitLabAdapter } from '../src/workspace/forges/gitlab.js'

const head = 'b'.repeat(40)
const project = 'https://gitlab.com/api/v4/projects/group%2Fsub%2Fproject'
const expectedRepository = { kind: 'gitlab' as const, host: 'gitlab.com', nameWithOwner: 'group/sub/project' }
const ref = { projectId: 'project-test', expectedRepository } as never as Record<string, never>

function target(token: string | null = null, host = 'gitlab.com'): ForgeTarget {
  return {
    kind: 'gitlab',
    host,
    repository: 'group/sub/project',
    webUrl: `https://${host}/group/sub/project`,
    root: '/checkout',
    remoteName: 'origin',
    credentials: { enabled: true, account: null, token: token === null ? null : Redacted.make(token), email: null },
  }
}

interface Recorded {
  readonly method: string
  readonly url: string
  readonly authorization: string | null
  readonly body: unknown
}
interface Reply {
  readonly status?: number
  readonly body?: unknown
  readonly headers?: Record<string, string>
}

const mergeRequest = {
  iid: 7,
  title: 'Draft: Fix the reader',
  web_url: 'https://gitlab.com/group/sub/project/-/merge_requests/7',
  state: 'opened',
  draft: true,
  author: { id: 1, username: 'author' },
  source_branch: 'fix/reader',
  target_branch: 'main',
  updated_at: '2026-11-02T10:00:00Z',
}
const detailBody = {
  ...mergeRequest,
  description: 'MR body',
  sha: head,
  detailed_merge_status: 'not_approved',
  merge_status: 'can_be_merged',
  has_conflicts: false,
  changes_count: '2',
  labels: ['bug'],
  assignees: [{ id: 2, username: 'maintainer' }],
  reviewers: [{ id: 3, username: 'reviewer' }],
  head_pipeline: { id: 99 },
  diff_refs: { base_sha: 'a'.repeat(40), start_sha: 'c'.repeat(40), head_sha: head },
}
const diffs = [
  { old_path: 'src/reader.ts', new_path: 'src/reader.ts', diff: '@@ -1,2 +1,2 @@\n-old\n+new\n+more\n context\n' },
  { old_path: 'logo.png', new_path: 'logo.png', diff: '', new_file: true },
]

function rig(
  routes: (request: Recorded) => Reply | undefined,
  options: { readonly environment?: Record<string, string>; readonly glab?: string | null } = {},
) {
  const requests: Recorded[] = []
  const commands: (readonly string[])[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const text = await request.text()
    const recorded: Recorded = {
      method: request.method,
      url: request.url,
      authorization: request.headers.get('authorization'),
      body: text ? JSON.parse(text) : undefined,
    }
    requests.push(recorded)
    const reply = routes(recorded) ?? { status: 404, body: { message: '404 Not found' } }
    return new Response(JSON.stringify(reply.body ?? {}), {
      status: reply.status ?? 200,
      headers: { 'content-type': 'application/json', ...reply.headers },
    })
  }) as typeof fetch
  const runner = CommandRunner.layerWithRunner(
    () => Effect.die('Unexpected unbounded run'),
    (command, args) =>
      Effect.sync(() => {
        commands.push([command, ...args])
        const token = options.glab ?? null
        const stdout = Stream.fromIterable([new TextEncoder().encode(token === null ? '' : `${token}\n`)])
        return {
          pid: 1,
          exitCode: Effect.succeed(token === null ? 1 : 0),
          isRunning: Effect.succeed(false),
          stdout,
          stderr: Stream.empty,
          all: stdout,
          kill: Effect.void,
        }
      }),
  )
  const http = FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchImpl)))
  const environment = ConfigProvider.layer(ConfigProvider.fromEnvRecord(options.environment ?? {}))
  const layer = Layer.mergeAll(runner, NodeFileSystem.layer, http, environment)
  const adapter = Effect.runPromise(makeGitLabAdapter.pipe(Effect.provide(layer)))
  return {
    requests,
    commands,
    run: async <A, E>(use: (adapter: ForgePullRequestAdapter) => Effect.Effect<A, E>) =>
      Effect.runPromise(use(await adapter)),
    fail: async <A>(use: (adapter: ForgePullRequestAdapter) => Effect.Effect<A, { readonly code: string }>) =>
      Effect.runPromise(Effect.flip(use(await adapter))).then(error => error.code),
  }
}

const path = (request: Recorded) => request.url.replace(project, '')

describe('GitLab merge request adapter', () => {
  it('prefers the saved token, then the environment token for its host, then the glab login', async () => {
    const ok = () => ({ body: { default_branch: 'main' } })
    const saved = rig(ok, { environment: { GITLAB_TOKEN: 'env-token' }, glab: 'glab-token' })
    expect(await saved.run(adapter => adapter.repository(target('saved-token')))).toEqual({ defaultBranch: 'main' })
    expect(saved.requests[0]?.authorization).toBe('Bearer saved-token')
    expect(saved.commands).toEqual([])

    const environment = rig(ok, { environment: { GITLAB_ACCESS_TOKEN: 'env-token' }, glab: 'glab-token' })
    await environment.run(adapter => adapter.repository(target()))
    expect(environment.requests[0]?.authorization).toBe('Bearer env-token')

    // GITLAB_TOKEN belongs to GITLAB_HOST; another host falls through to glab.
    const glab = rig(ok, {
      environment: { GITLAB_TOKEN: 'env-token', GITLAB_HOST: 'https://gitlab.example.com' },
      glab: 'glab-token',
    })
    await glab.run(adapter => adapter.repository(target()))
    expect(glab.requests[0]?.authorization).toBe('Bearer glab-token')
    expect(glab.commands).toEqual([['glab', 'config', 'get', 'token', '--host', 'gitlab.com']])

    const anonymous = rig(ok)
    await anonymous.run(adapter => adapter.repository(target()))
    expect(anonymous.requests[0]?.authorization).toBeNull()
  })

  it('reports a private project seen anonymously, and a rejected token, as signed out', async () => {
    expect(await rig(() => undefined).fail(adapter => adapter.repository(target()))).toBe('unauthenticated')
    expect(await rig(() => ({ status: 401 })).fail(adapter => adapter.list(target('bad'), {} as never, null))).toBe(
      'unauthenticated',
    )
  })

  it('lists merge requests with GitLab filters and maps them to summaries', async () => {
    const harness = rig(() => ({
      body: [mergeRequest, { ...mergeRequest, iid: 8, state: 'merged', draft: false }],
      headers: { 'x-next-page': '2' },
    }))
    const result = await harness.run(adapter =>
      adapter.list(target(), { state: 'all', query: 'reader', currentBranchOnly: true } as never, 'fix/reader'),
    )
    const url = new URL(harness.requests[0]?.url ?? '')
    expect(url.pathname).toBe('/api/v4/projects/group%2Fsub%2Fproject/merge_requests')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      state: 'all',
      search: 'reader',
      source_branch: 'fix/reader',
      per_page: '100',
    })
    expect(result.truncated).toBe(true)
    expect(result.items[0]).toEqual({
      number: 7,
      title: 'Draft: Fix the reader',
      url: mergeRequest.web_url,
      state: 'open',
      isDraft: true,
      author: 'author',
      headRefName: 'fix/reader',
      baseRefName: 'main',
      updatedAt: '2026-11-02T10:00:00Z',
      additions: 0,
      deletions: 0,
      reviewDecision: '',
    })
    expect(result.items[1]?.state).toBe('merged')
  })

  it('builds a detail from the merge request, its diffs, notes and approvals', async () => {
    const harness = rig(request => {
      const route = path(request).split('?')[0]
      if (route === '/merge_requests/7') return { body: detailBody }
      if (route === '/merge_requests/7/diffs') return { body: diffs }
      if (route === '/merge_requests/7/notes')
        return {
          body: [
            { id: 3, body: 'second', author: { username: 'b' }, created_at: '2026-11-03T00:00:00Z' },
            {
              id: 2,
              body: 'inline',
              author: { username: 'b' },
              created_at: '2026-11-02T00:00:00Z',
              type: 'DiffNote',
              position: { new_path: 'src/reader.ts', new_line: 1 },
            },
            { id: 1, body: 'added a commit', system: true, created_at: '2026-11-01T00:00:00Z' },
            { id: 0, body: 'first', author: null, created_at: '2026-11-01T00:00:00Z' },
          ],
        }
      if (route === '/merge_requests/7/approvals')
        return { body: { approved: false, approvals_left: 1, approved_by: [{ user: { username: 'lead' } }] } }
      return undefined
    })
    const detail = await harness.run(adapter => adapter.detail(target(), 7))
    expect(detail).toMatchObject({
      body: 'MR body',
      headRevision: head,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'BLOCKED',
      reviewDecision: 'REVIEW_REQUIRED',
      changedFiles: 2,
      additions: 2,
      deletions: 1,
      files: [
        { path: 'src/reader.ts', additions: 2, deletions: 1 },
        { path: 'logo.png', additions: 0, deletions: 0 },
      ],
      filesTruncated: false,
      labels: ['bug'],
      assignees: ['maintainer'],
      reviewers: ['reviewer'],
      reviews: [{ id: 'approval-lead', author: 'lead', state: 'APPROVED', submittedAt: null }],
    })
    expect(detail.comments.map(comment => comment.body)).toEqual(['first', 'second'])
    expect(detail.comments[1]?.url).toBe('https://gitlab.com/group/sub/project/-/merge_requests/7#note_3')
  })

  it('returns one file as a unified diff with hunks and a binary file as unavailable', async () => {
    const harness = rig(request => (path(request).startsWith('/merge_requests/7/diffs') ? { body: diffs } : undefined))
    const text = await harness.run(adapter => adapter.diff(target(), 7, 'src/reader.ts'))
    expect(text.available).toBe(true)
    expect(text.patch).toBe(
      'diff --git a/src/reader.ts b/src/reader.ts\n--- a/src/reader.ts\n+++ b/src/reader.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n+more\n context\n',
    )
    expect(await harness.run(adapter => adapter.diff(target(), 7, 'logo.png'))).toEqual({
      available: false,
      patch: '',
      truncated: false,
    })
    const whole = await harness.run(adapter => adapter.diff(target(), 7))
    expect(whole.patch).toContain('diff --git a/logo.png b/logo.png\nnew file mode 100644\n--- /dev/null')
    expect(await harness.fail(adapter => adapter.diff(target(), 7, 'missing.ts'))).toBe('not-found')
  })

  it('maps pipeline jobs to check buckets', async () => {
    const harness = rig(request => {
      const route = path(request).split('?')[0]
      if (route === '/merge_requests/7') return { body: detailBody }
      if (route === '/pipelines/99/jobs')
        return {
          body: [
            { name: 'test', status: 'failed', stage: 'test', web_url: 'https://gitlab.com/job/1' },
            { name: 'lint', status: 'failed', stage: 'test', allow_failure: true, web_url: 'javascript:alert(1)' },
            { name: 'deploy', status: 'manual', stage: 'deploy' },
            { name: 'build', status: 'running', stage: 'build' },
          ],
        }
      return undefined
    })
    const checks = Schema.decodeUnknownSync(pullRequestChecksSchema)(
      await harness.run(adapter => adapter.checks(target(), 7)),
    )
    expect(checks.items).toEqual([
      { name: 'test', state: 'FAILED', bucket: 'fail', link: 'https://gitlab.com/job/1', workflow: 'test' },
      { name: 'lint', state: 'FAILED', bucket: 'pass', link: null, workflow: 'test' },
      { name: 'deploy', state: 'MANUAL', bucket: 'skipping', link: null, workflow: 'deploy' },
      { name: 'build', state: 'RUNNING', bucket: 'pending', link: null, workflow: 'build' },
    ])
  })

  it('groups inline discussions into threads and pages by number', async () => {
    const harness = rig(() => ({
      headers: { 'x-next-page': '3' },
      body: [
        { id: 'general', individual_note: true, notes: [{ id: 1, body: 'hi', created_at: 'x' }] },
        {
          id: 'abc123',
          notes: [
            {
              id: 2,
              body: 'nit',
              author: { username: 'r' },
              created_at: '2026-11-02T00:00:00Z',
              type: 'DiffNote',
              resolvable: true,
              resolved: true,
              position: { new_path: 'src/reader.ts', new_line: 4 },
            },
            {
              id: 3,
              body: 'done',
              author: { username: 'a' },
              created_at: '2026-11-02T01:00:00Z',
              type: 'DiffNote',
              resolvable: true,
              resolved: true,
              position: { new_path: 'src/reader.ts', new_line: 4 },
            },
          ],
        },
      ],
    }))
    const threads = Schema.decodeUnknownSync(pullRequestThreadsSchema)(
      await harness.run(adapter => adapter.threads(target(), 7, '2')),
    )
    expect(harness.requests[0]?.url).toContain('/merge_requests/7/discussions?per_page=50&page=2')
    expect(threads).toMatchObject({
      nextCursor: '3',
      items: [{ id: 'abc123', path: 'src/reader.ts', line: 4, resolved: true, commentsTruncated: false }],
    })
    expect(threads.items[0]?.comments.map(comment => comment.author)).toEqual(['r', 'a'])
    expect(await harness.fail(adapter => adapter.threads(target(), 7, 'nope'))).toBe('invalid-request')
  })

  it('merges with the head guard and squash flag, and needs a token to write', async () => {
    const harness = rig(() => ({ body: {} }))
    await harness.run(adapter =>
      adapter.action(target('t'), {
        ...ref,
        number: 7,
        action: 'merge',
        mergeMethod: 'squash',
        headRevision: head,
      } as never),
    )
    expect(harness.requests[0]).toMatchObject({
      method: 'PUT',
      url: `${project}/merge_requests/7/merge`,
      authorization: 'Bearer t',
      body: { sha: head, squash: true },
    })
    expect(await harness.fail(adapter => adapter.comment(target(), { ...ref, number: 7, body: 'hi' } as never))).toBe(
      'unauthenticated',
    )
    expect(harness.requests).toHaveLength(1)
  })

  it('posts inline review comments with the diff refs before approving the reviewed head', async () => {
    const harness = rig(request => (path(request) === '/merge_requests/7' ? { body: detailBody } : { body: {} }))
    await harness.run(adapter =>
      adapter.review(target('t'), {
        ...ref,
        number: 7,
        verdict: 'approve',
        body: 'Looks good',
        headRevision: head,
        comments: [{ path: 'src/reader.ts', line: 2, side: 'RIGHT', body: 'nice' }],
      } as never),
    )
    const writes = harness.requests.filter(request => request.method === 'POST')
    expect(writes.map(path)).toEqual([
      '/merge_requests/7/discussions',
      '/merge_requests/7/notes',
      '/merge_requests/7/approve',
    ])
    expect(writes[0]?.body).toMatchObject({
      body: 'nice',
      position: {
        position_type: 'text',
        base_sha: 'a'.repeat(40),
        head_sha: head,
        new_path: 'src/reader.ts',
        new_line: 2,
      },
    })
    expect(writes[2]?.body).toEqual({ sha: head })
  })

  it('refuses what GitLab cannot do', async () => {
    const harness = rig(() => ({ body: {} }))
    expect(
      await harness.fail(adapter =>
        adapter.review(target('t'), {
          ...ref,
          number: 7,
          verdict: 'request-changes',
          body: 'no',
          headRevision: head,
        } as never),
      ),
    ).toBe('unsupported')
    expect(
      await harness.fail(adapter =>
        adapter.action(target('t'), {
          ...ref,
          number: 7,
          action: 'merge',
          mergeMethod: 'rebase',
          headRevision: head,
        } as never),
      ),
    ).toBe('unsupported')
    expect(
      await harness.fail(adapter =>
        adapter.create(target('t'), { ...ref, title: 'New', body: '', base: 'main', draft: false } as never),
      ),
    ).toBe('invalid-request')
    expect(harness.requests).toEqual([])
  })

  it('creates a draft merge request and toggles drafts through the title', async () => {
    const harness = rig(request =>
      request.method === 'POST'
        ? { status: 201, body: { iid: 12 } }
        : request.method === 'GET'
          ? { body: detailBody }
          : { body: {} },
    )
    expect(
      await harness.run(adapter =>
        adapter.create(target('t'), {
          ...ref,
          title: 'New',
          body: 'Body',
          base: 'main',
          head: 'feature',
          draft: true,
        } as never),
      ),
    ).toBe(12)
    expect(harness.requests[0]?.body).toEqual({
      source_branch: 'feature',
      target_branch: 'main',
      title: 'Draft: New',
      description: 'Body',
    })
    await harness.run(adapter => adapter.action(target('t'), { ...ref, number: 7, action: 'ready' } as never))
    expect(harness.requests.at(-1)).toMatchObject({ method: 'PUT', body: { title: 'Fix the reader' } })
  })

  it('looks reviewers up by username and replaces the reviewer list', async () => {
    const harness = rig(request => {
      if (request.url.includes('/users?username=newbie')) return { body: [{ id: 9, username: 'newbie' }] }
      if (request.method === 'GET') return { body: detailBody }
      return { body: {} }
    })
    await harness.run(adapter =>
      adapter.update(target('t'), {
        ...ref,
        number: 7,
        addReviewers: ['newbie'],
        removeReviewers: ['reviewer'],
        addLabels: ['a', 'b'],
      } as never),
    )
    expect(harness.requests.at(-1)).toMatchObject({ method: 'PUT', body: { reviewer_ids: [9], add_labels: 'a,b' } })
  })
})
