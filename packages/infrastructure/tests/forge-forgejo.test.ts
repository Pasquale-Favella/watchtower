import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import type { ForgePullRequestAdapter, ForgeTarget } from '@watchtower/core/ports/forge-pull-requests'
import { CommandRunner } from '@watchtower/core/ports/process'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import { pullRequestDetailSchema, pullRequestThreadsSchema } from '@watchtower/shared/schemas/workspace-pull-requests'
import * as ConfigProvider from 'effect/ConfigProvider'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import * as Layer from 'effect/Layer'
import * as Redacted from 'effect/Redacted'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'

import { makeForgejoAdapter } from '../src/workspace/forges/forgejo.js'

const API = 'https://codeberg.org/api/v1/repos/owner/repo'
const head = 'b'.repeat(40)
const projectId = 'project-test' as ProjectId
const expectedRepository = { kind: 'forgejo', host: 'codeberg.org', nameWithOwner: 'owner/repo' } as const

function target(token: string | null = 'saved-token'): ForgeTarget {
  return {
    kind: 'forgejo',
    host: 'codeberg.org',
    repository: 'owner/repo',
    webUrl: 'https://codeberg.org/owner/repo',
    root: '/checkout',
    remoteName: 'origin',
    credentials: { enabled: true, account: null, token: token === null ? null : Redacted.make(token), email: null },
  }
}

const pull = {
  number: 7,
  title: 'WIP: Fix the reader',
  body: 'Body',
  html_url: 'https://codeberg.org/owner/repo/pulls/7',
  user: { login: 'author' },
  state: 'open',
  merged: false,
  mergeable: true,
  head: { ref: 'fix/reader', label: 'fix/reader', sha: head, repo: { full_name: 'owner/repo' } },
  base: { ref: 'main', label: 'main', sha: 'c'.repeat(40), repo: { full_name: 'owner/repo' } },
  updated_at: '2026-11-02T11:00:00+01:00',
  additions: 3,
  deletions: 1,
  changed_files: 1,
  labels: [{ id: 4, name: 'bug' }],
  assignees: [{ login: 'maintainer' }],
  requested_reviewers: [],
}
const reviewComment = (id: number, created: string, extra: Record<string, unknown> = {}) => ({
  id,
  body: 'inline ' + id,
  user: { login: 'reviewer' },
  created_at: created,
  html_url: 'https://codeberg.org/owner/repo/pulls/7/files#issuecomment-' + id,
  path: 'src/reader.ts',
  position: 12,
  original_position: 0,
  resolver: null,
  ...extra,
})
const DIFF = [
  'diff --git a/README.md b/README.md',
  'index 1..2 100644',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -1 +1 @@',
  '-old',
  '+new',
  'diff --git a/src/reader.ts b/src/reader.ts',
  'index 3..4 100644',
  '--- a/src/reader.ts',
  '+++ b/src/reader.ts',
  '@@ -10,2 +10,3 @@',
  ' a',
  '+b',
  ' c',
  'diff --git a/logo.png b/logo.png',
  'Binary files a/logo.png and b/logo.png differ',
  '',
].join('\n')

interface Call {
  readonly method: string
  readonly url: string
  readonly authorization: string | null
  readonly body: unknown
}
interface Reply {
  readonly status?: number
  readonly json?: unknown
  readonly text?: string
  readonly headers?: Record<string, string>
}

function rig(respond: (call: Call) => Reply | undefined, env: Record<string, string> = {}) {
  const calls: Call[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const raw = await request.text()
    const call: Call = {
      method: request.method,
      url: request.url,
      authorization: request.headers.get('authorization'),
      body: raw ? JSON.parse(raw) : undefined,
    }
    calls.push(call)
    const reply = respond(call) ?? { status: 404, json: { message: 'missing' } }
    const body = reply.text ?? JSON.stringify(reply.json ?? null)
    return new Response(reply.status === 204 ? null : body, {
      status: reply.status ?? 200,
      headers: reply.headers ?? {},
    })
  }) as typeof fetch
  const layer = Layer.mergeAll(
    FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchImpl))),
    CommandRunner.layerWithRunner(
      () => Effect.die('Forgejo runs no CLI'),
      () => Effect.die('Forgejo runs no CLI'),
    ),
    NodeFileSystem.layer,
    Layer.succeed(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
  )
  return {
    calls,
    run: <A, E>(use: (adapter: ForgePullRequestAdapter) => Effect.Effect<A, E>) =>
      Effect.runPromise(Effect.flatMap(makeForgejoAdapter, use).pipe(Effect.provide(layer))),
    exit: <A, E>(use: (adapter: ForgePullRequestAdapter) => Effect.Effect<A, E>) =>
      Effect.runPromise(Effect.exit(Effect.flatMap(makeForgejoAdapter, use)).pipe(Effect.provide(layer))),
  }
}

const codeOf = (exit: Exit.Exit<unknown, unknown>): string | undefined => {
  if (Exit.isSuccess(exit)) return undefined
  const error = Exit.findErrorOption(exit)
  return error._tag === 'Some' ? (error.value as { code?: string }).code : undefined
}

describe('Forgejo pull request adapter', () => {
  it('prefers the saved token, then FORGEJO_TOKEN, then GITEA_TOKEN, and reads anonymously without one', async () => {
    const repository = () => ({ json: { default_branch: 'main' } })
    const env = { FORGEJO_TOKEN: 'forgejo-env', GITEA_TOKEN: 'gitea-env' }
    const saved = rig(repository, env)
    await saved.run(adapter => adapter.repository(target('saved-token')))
    expect(saved.calls[0]?.authorization).toBe('token saved-token')

    const forgejo = rig(repository, env)
    await forgejo.run(adapter => adapter.repository(target(null)))
    expect(forgejo.calls[0]?.authorization).toBe('token forgejo-env')

    const gitea = rig(repository, { GITEA_TOKEN: 'gitea-env' })
    await gitea.run(adapter => adapter.repository(target(null)))
    expect(gitea.calls[0]?.authorization).toBe('token gitea-env')

    const anonymous = rig(repository)
    expect(await anonymous.run(adapter => adapter.repository(target(null)))).toEqual({ defaultBranch: 'main' })
    expect(anonymous.calls[0]?.authorization).toBeNull()
  })

  it('refuses changes without a token before any request', async () => {
    const harness = rig(() => ({ status: 201, json: {} }))
    const exit = await harness.exit(adapter =>
      adapter.comment(target(null), { projectId, number: 7, expectedRepository, body: 'Hello' }),
    )
    expect(codeOf(exit)).toBe('unauthenticated')
    expect(harness.calls).toHaveLength(0)
  })

  it('reads a rejected token as signed out', async () => {
    const harness = rig(() => ({ status: 401, json: { message: 'token is invalid' } }))
    const exit = await harness.exit(adapter => adapter.detail(target('stale'), 7))
    expect(codeOf(exit)).toBe('unauthenticated')
    expect(JSON.stringify(exit)).not.toContain('stale')
  })

  it('lists across pages, tells merged from closed rows and stays on the forge origin', async () => {
    const merged = { ...pull, number: 8, title: 'Merged one', state: 'closed', merged: true }
    const closed = { ...pull, number: 9, title: 'Closed one', state: 'closed', merged: false }
    const harness = rig(call => {
      if (call.url === API + '/pulls?state=closed&sort=recentupdate&limit=50&page=1')
        return { json: [closed], headers: { link: '<' + API + '/pulls?state=closed&page=2>; rel="next"' } }
      if (call.url === API + '/pulls?state=closed&page=2')
        return { json: [merged], headers: { link: '<https://evil.example/steal>; rel="next"' } }
      return undefined
    })
    const result = await harness.run(adapter => adapter.list(target(), { projectId, state: 'merged' }, 'fix/reader'))
    expect(result.truncated).toBe(false)
    expect(result.items).toEqual([
      {
        number: 8,
        title: 'Merged one',
        url: 'https://codeberg.org/owner/repo/pulls/7',
        state: 'merged',
        isDraft: false,
        author: 'author',
        headRefName: 'fix/reader',
        baseRefName: 'main',
        updatedAt: '2026-11-02T10:00:00.000Z',
        additions: 3,
        deletions: 1,
        reviewDecision: '',
      },
    ])
    expect(harness.calls.every(call => call.url.startsWith('https://codeberg.org/'))).toBe(true)
  })

  it('maps details, files, general comments and submitted reviews', async () => {
    const harness = rig(call => {
      if (call.url === API + '/pulls/7') return { json: pull }
      if (call.url.startsWith(API + '/pulls/7/files'))
        return { json: [{ filename: 'src/reader.ts', additions: 3, deletions: 1, status: 'modified' }] }
      if (call.url === API + '/issues/7/comments')
        return {
          json: [
            {
              id: 11,
              body: 'Looks good',
              user: { login: 'friend' },
              created_at: '2026-11-02T09:00:00Z',
              html_url: 'https://codeberg.org/owner/repo/pulls/7#issuecomment-11',
            },
          ],
        }
      if (call.url.startsWith(API + '/pulls/7/reviews'))
        return {
          json: [
            {
              id: 1,
              body: 'Fix it',
              user: { login: 'reviewer' },
              state: 'REQUEST_CHANGES',
              submitted_at: '2026-11-02T08:00:00Z',
              comments_count: 0,
            },
            {
              id: 2,
              body: '',
              user: { login: 'reviewer' },
              state: 'APPROVED',
              submitted_at: '2026-11-02T09:30:00Z',
              comments_count: 0,
            },
            { id: 3, body: '', user: { login: 'drafter' }, state: 'PENDING', submitted_at: null, comments_count: 1 },
          ],
        }
      return undefined
    })
    const detail = await harness.run(adapter => adapter.detail(target(), 7))
    expect(detail).toMatchObject({
      number: 7,
      isDraft: true,
      headRevision: head,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'DRAFT',
      reviewDecision: 'APPROVED',
      changedFiles: 1,
      files: [{ path: 'src/reader.ts', additions: 3, deletions: 1 }],
      filesTruncated: false,
      labels: ['bug'],
      assignees: ['maintainer'],
      reviewers: [],
      comments: [{ id: '11', author: 'friend', body: 'Looks good', createdAt: '2026-11-02T09:00:00.000Z' }],
      reviews: [
        { id: '1', state: 'CHANGES_REQUESTED', author: 'reviewer' },
        { id: '2', state: 'APPROVED', author: 'reviewer' },
      ],
    })
    const decoded = Schema.decodeUnknownSync(pullRequestDetailSchema)({
      ...detail,
      repository: 'owner/repo',
      repositoryIdentity: expectedRepository,
    })
    expect(decoded.number).toBe(7)
  })

  it('cuts one file out of the pull request diff and reports a binary file as unavailable', async () => {
    const harness = rig(call => (call.url === API + '/pulls/7.diff' ? { text: DIFF } : undefined))
    const one = await harness.run(adapter => adapter.diff(target(), 7, 'src/reader.ts'))
    expect(one.available).toBe(true)
    expect(one.patch).toContain('@@ -10,2 +10,3 @@')
    expect(one.patch).not.toContain('README.md')
    expect(await harness.run(adapter => adapter.diff(target(), 7, 'logo.png'))).toEqual({
      available: false,
      patch: '',
      truncated: false,
    })
    const whole = await harness.run(adapter => adapter.diff(target(), 7))
    expect(whole).toEqual({ available: true, patch: DIFF, truncated: false })
    expect(codeOf(await harness.exit(adapter => adapter.diff(target(), 7, 'missing.ts')))).toBe('not-found')
  })

  it('groups inline review comments on one line into a thread', async () => {
    const harness = rig(call => {
      if (call.url.startsWith(API + '/pulls/7/reviews?'))
        return {
          json: [
            {
              id: 1,
              body: '',
              user: { login: 'reviewer' },
              state: 'COMMENT',
              submitted_at: '2026-11-02T08:00:00Z',
              comments_count: 2,
            },
            {
              id: 2,
              body: '',
              user: { login: 'author' },
              state: 'COMMENT',
              submitted_at: '2026-11-02T09:00:00Z',
              comments_count: 1,
            },
          ],
        }
      if (call.url === API + '/pulls/7/reviews/1/comments')
        return {
          json: [
            reviewComment(21, '2026-11-02T08:00:00Z'),
            reviewComment(22, '2026-11-02T08:01:00Z', { position: 0, original_position: 4, resolver: { login: 'x' } }),
          ],
        }
      if (call.url === API + '/pulls/7/reviews/2/comments')
        return { json: [reviewComment(23, '2026-11-02T09:00:00Z', { user: { login: 'author' } })] }
      return undefined
    })
    const threads = await harness.run(adapter => adapter.threads(target(), 7))
    expect(Schema.decodeUnknownSync(pullRequestThreadsSchema)(threads)).toBeTruthy()
    expect(threads.nextCursor).toBeNull()
    expect(threads.items).toMatchObject([
      {
        id: '21',
        path: 'src/reader.ts',
        line: 12,
        resolved: false,
        comments: [{ id: '21' }, { id: '23', author: 'author' }],
      },
      { id: '22', line: 4, resolved: true, comments: [{ id: '22' }] },
    ])
  })

  it('answers a thread with a comment on the same line after checking it belongs to the pull request', async () => {
    const harness = rig(call => {
      if (call.method === 'GET' && call.url === API + '/pulls/7') return { json: pull }
      if (call.url.startsWith(API + '/pulls/7/reviews?'))
        return {
          json: [
            {
              id: 1,
              body: '',
              user: { login: 'reviewer' },
              state: 'COMMENT',
              submitted_at: '2026-11-02T08:00:00Z',
              comments_count: 1,
            },
          ],
        }
      if (call.url === API + '/pulls/7/reviews/1/comments')
        return { json: [reviewComment(22, '2026-11-02T08:01:00Z', { position: 0, original_position: 4 })] }
      if (call.method === 'POST') return { json: { id: 9 } }
      return undefined
    })
    const ref = { projectId, number: 7, expectedRepository }
    expect(codeOf(await harness.exit(adapter => adapter.reply(target(), { ...ref, threadId: '99', body: 'Hi' })))).toBe(
      'not-found',
    )
    await harness.run(adapter => adapter.reply(target(), { ...ref, threadId: '22', body: 'Done' }))
    expect(harness.calls.filter(call => call.method === 'POST')).toEqual([
      {
        method: 'POST',
        url: API + '/pulls/7/reviews',
        authorization: 'token saved-token',
        body: {
          event: 'COMMENT',
          body: '',
          commit_id: head,
          comments: [{ path: 'src/reader.ts', body: 'Done', new_position: 0, old_position: 4 }],
        },
      },
    ])
  })

  it('submits a review with inline comments on either side', async () => {
    const harness = rig(call => (call.method === 'POST' ? { json: { id: 5 } } : undefined))
    await harness.run(adapter =>
      adapter.review(target(), {
        projectId,
        number: 7,
        expectedRepository,
        verdict: 'request-changes',
        body: 'Please fix',
        headRevision: head,
        comments: [
          { path: 'src/reader.ts', line: 12, side: 'RIGHT', body: 'new side' },
          { path: 'src/reader.ts', line: 4, side: 'LEFT', body: 'old side' },
        ],
      }),
    )
    expect(harness.calls).toEqual([
      {
        method: 'POST',
        url: API + '/pulls/7/reviews',
        authorization: 'token saved-token',
        body: {
          event: 'REQUEST_CHANGES',
          body: 'Please fix',
          commit_id: head,
          comments: [
            { path: 'src/reader.ts', body: 'new side', new_position: 12, old_position: 0 },
            { path: 'src/reader.ts', body: 'old side', new_position: 0, old_position: 4 },
          ],
        },
      },
    ])
  })

  it('merges with the head guard and reads a refused merge as a conflict', async () => {
    const harness = rig(call =>
      call.url === API + '/pulls/7/merge' ? { status: 405, json: { message: 'not mergeable' } } : undefined,
    )
    const exit = await harness.exit(adapter =>
      adapter.action(target(), {
        projectId,
        number: 7,
        expectedRepository,
        action: 'merge',
        mergeMethod: 'rebase',
        headRevision: head,
      }),
    )
    expect(codeOf(exit)).toBe('conflict')
    expect(harness.calls[0]?.body).toEqual({ Do: 'rebase', head_commit_id: head })
  })

  it('replaces the label set by id and requests reviewers', async () => {
    const harness = rig(call => {
      if (call.method === 'GET' && call.url === API + '/pulls/7') return { json: pull }
      if (call.url.startsWith(API + '/labels'))
        return {
          json: [
            { id: 4, name: 'bug' },
            { id: 5, name: 'ready' },
          ],
        }
      if (call.method !== 'GET') return { status: call.method === 'DELETE' ? 204 : 200, json: {} }
      return undefined
    })
    await harness.run(adapter =>
      adapter.update(target(), {
        projectId,
        number: 7,
        expectedRepository,
        addLabels: ['ready'],
        removeLabels: ['bug'],
        addReviewers: ['friend'],
      }),
    )
    const writes = harness.calls.filter(call => call.method !== 'GET')
    expect(writes).toMatchObject([
      { method: 'PUT', url: API + '/issues/7/labels', body: { labels: [5] } },
      { method: 'POST', url: API + '/pulls/7/requested_reviewers', body: { reviewers: ['friend'] } },
    ])
  })

  it('creates a draft through the title and needs a head branch', async () => {
    const harness = rig(call => (call.method === 'POST' ? { status: 201, json: { ...pull, number: 12 } } : undefined))
    const create = { projectId, expectedRepository, title: 'Add it', body: 'Body', base: 'main', draft: true }
    expect(codeOf(await harness.exit(adapter => adapter.create(target(), create)))).toBe('invalid-request')
    expect(await harness.run(adapter => adapter.create(target(), { ...create, head: 'feature' }))).toBe(12)
    expect(harness.calls.at(-1)?.body).toEqual({ head: 'feature', base: 'main', title: 'WIP: Add it', body: 'Body' })
  })

  it('refuses what the API cannot do', async () => {
    const harness = rig(() => undefined)
    const ref = { projectId, number: 7, expectedRepository }
    expect(
      codeOf(
        await harness.exit(adapter => adapter.resolveThread(target(), { ...ref, threadId: '21', resolved: true })),
      ),
    ).toBe('unsupported')
    expect(codeOf(await harness.exit(adapter => adapter.action(target(), { ...ref, action: 'ready' })))).toBe(
      'unsupported',
    )
    expect(harness.calls).toHaveLength(0)
  })
})
