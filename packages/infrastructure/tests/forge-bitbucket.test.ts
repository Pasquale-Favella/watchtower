import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import type { ForgePullRequestAdapter, ForgeTarget } from '@watchtower/core/ports/forge-pull-requests'
import { CommandRunner } from '@watchtower/core/ports/process'
import type { ForgeHostCredentials } from '@watchtower/core/ports/source-control-settings'
import { recognizeForgeRemote } from '@watchtower/shared/schemas/forges'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import {
  pullRequestChecksSchema,
  pullRequestDetailSchema,
  pullRequestDiffSchema,
  pullRequestSummarySchema,
  pullRequestThreadsSchema,
} from '@watchtower/shared/schemas/workspace-pull-requests'
import * as ConfigProvider from 'effect/ConfigProvider'
import * as Effect from 'effect/Effect'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import * as Layer from 'effect/Layer'
import * as Redacted from 'effect/Redacted'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'

import { makeBitbucketAdapter } from '../src/workspace/forges/bitbucket.js'

const API = 'https://api.bitbucket.org/2.0/repositories/team/repo'
const projectId = 'project-test' as ProjectId
const expectedRepository = { kind: 'bitbucket' as const, host: 'bitbucket.org', nameWithOwner: 'team/repo' }
const head = 'abcdef0123456789abcdef0123456789abcdef01'

const recognized = recognizeForgeRemote('git@bitbucket.org:team/repo.git')
if (!recognized) throw new Error('bitbucket remote not recognized')
const remote = recognized

function target(credentials: Partial<ForgeHostCredentials> = {}): ForgeTarget {
  return {
    ...remote,
    root: '/checkout',
    remoteName: 'origin',
    credentials: { enabled: true, account: null, token: null, email: null, ...credentials },
  }
}

interface Seen {
  readonly method: string
  readonly url: URL
  readonly headers: Headers
  readonly body: unknown
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })

function rig(respond: (request: Seen) => Response, environment: Record<string, string> = {}) {
  const seen: Seen[] = []
  const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => {
    const raw = init?.body
    const text = typeof raw === 'string' ? raw : raw instanceof Uint8Array ? new TextDecoder().decode(raw) : undefined
    const request: Seen = {
      method: init?.method ?? 'GET',
      url: new URL(input instanceof Request ? input.url : String(input)),
      headers: new Headers(init?.headers),
      body: text ? JSON.parse(text) : undefined,
    }
    seen.push(request)
    return Promise.resolve(respond(request))
  }) as typeof fetch
  const layer = Layer.mergeAll(
    FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchImpl))),
    CommandRunner.layerWithRunner(
      () => Effect.die('no CLI is used'),
      () => Effect.die('no CLI is used'),
    ),
    NodeFileSystem.layer,
    ConfigProvider.layer(ConfigProvider.fromEnvRecord(environment)),
  )
  return {
    seen,
    run: <A, E>(use: (adapter: ForgePullRequestAdapter) => Effect.Effect<A, E>) =>
      Effect.runPromise(Effect.flatMap(makeBitbucketAdapter, use).pipe(Effect.provide(layer))),
  }
}

const pullRequest = {
  id: 7,
  title: 'Fix the reader',
  description: 'PR body',
  state: 'OPEN',
  draft: false,
  author: { nickname: 'author', display_name: 'The Author' },
  source: { branch: { name: 'fix/reader' }, commit: { hash: 'abcdef012345' } },
  destination: { branch: { name: 'main' }, commit: { hash: '1234567890ab' } },
  updated_on: '2026-11-02T10:00:00.123456+00:00',
  reviewers: [{ nickname: 'reviewer' }],
  participants: [
    {
      user: { nickname: 'reviewer', uuid: '{r-1}' },
      role: 'REVIEWER',
      approved: true,
      participated_on: '2026-11-02T11:00:00+00:00',
    },
    { user: { nickname: 'other', uuid: '{o-1}' }, role: 'PARTICIPANT', approved: false, state: null },
  ],
  links: { html: { href: 'https://bitbucket.org/team/repo/pull-requests/7' } },
}

const comments = [
  { id: 1, content: { raw: 'General note' }, user: { nickname: 'author' }, created_on: '2026-11-02T10:00:00+00:00' },
  {
    id: 2,
    content: { raw: 'Inline root' },
    user: { nickname: 'reviewer' },
    created_on: '2026-11-02T10:05:00+00:00',
    inline: { path: 'src/reader.ts', from: null, to: 12 },
    resolution: { type: 'resolved' },
  },
  {
    id: 3,
    content: { raw: 'Reply' },
    user: { nickname: 'author' },
    created_on: '2026-11-02T10:06:00+00:00',
    parent: { id: 2 },
    inline: { path: 'src/reader.ts', to: 12 },
  },
  { id: 4, content: { raw: '' }, deleted: true, created_on: '2026-11-02T10:07:00+00:00' },
]

const DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 111..222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1 +1 @@',
  '-old',
  '+new',
  'diff --git a/src/reader.ts b/src/reader.ts',
  'index 333..444 100644',
  '--- a/src/reader.ts',
  '+++ b/src/reader.ts',
  '@@ -10,2 +10,3 @@',
  ' keep',
  '+added',
  ' keep',
  'diff --git a/logo.png b/logo.png',
  'Binary files a/logo.png and b/logo.png differ',
  '',
].join('\n')

describe('Bitbucket pull request adapter', () => {
  it('prefers a saved token, as Basic with the account email, then BITBUCKET_TOKEN, and reads anonymously without either', async () => {
    const answer = () => json({ mainbranch: { name: 'main' } })
    const basic = rig(answer, { BITBUCKET_TOKEN: 'from-env' })
    await basic.run(adapter =>
      adapter.repository(target({ token: Redacted.make('api-token'), email: 'me@example.com' })),
    )
    expect(basic.seen[0]?.headers.get('authorization')).toBe(
      'Basic ' + Buffer.from('me@example.com:api-token').toString('base64'),
    )

    const bearer = rig(answer, { BITBUCKET_TOKEN: 'from-env' })
    await bearer.run(adapter => adapter.repository(target({ token: Redacted.make('access-token') })))
    expect(bearer.seen[0]?.headers.get('authorization')).toBe('Bearer access-token')

    const environment = rig(answer, { BITBUCKET_TOKEN: 'from-env' })
    expect(await environment.run(adapter => adapter.repository(target()))).toEqual({ defaultBranch: 'main' })
    expect(environment.seen[0]?.headers.get('authorization')).toBe('Bearer from-env')
    expect(environment.seen[0]?.url.href).toBe(API)

    const anonymous = rig(answer)
    await anonymous.run(adapter => adapter.repository(target()))
    expect(anonymous.seen[0]?.headers.has('authorization')).toBe(false)
    const refused = await anonymous.run(adapter =>
      Effect.flip(adapter.comment(target(), { projectId, number: 7, expectedRepository, body: 'hi' })),
    )
    expect(refused.code).toBe('unauthenticated')
    expect(anonymous.seen).toHaveLength(1)
  })

  it('lists with repeated states, an escaped BBQL filter and same-origin pagination only', async () => {
    const harness = rig(request =>
      request.url.searchParams.has('page')
        ? json({ values: [{ ...pullRequest, id: 8, state: 'DECLINED' }], next: 'https://evil.example/next' })
        : json({ values: [{ ...pullRequest, state: 'SUPERSEDED' }], next: API + '/pullrequests?page=2' }),
    )
    const result = await harness.run(adapter =>
      adapter.list(
        target(),
        { projectId, state: 'closed', query: 'say "hi" \\ there', currentBranchOnly: true },
        'fix/reader',
      ),
    )
    const first = new URL(harness.seen[0]?.url ?? '')
    expect(first.pathname).toBe('/2.0/repositories/team/repo/pullrequests')
    expect(first.searchParams.getAll('state')).toEqual(['DECLINED', 'SUPERSEDED'])
    expect(first.searchParams.get('q')).toBe(
      '(title ~ "say \\"hi\\" \\\\ there" OR description ~ "say \\"hi\\" \\\\ there") AND source.branch.name = "fix/reader"',
    )
    expect(harness.seen).toHaveLength(2)
    expect(result.truncated).toBe(true)
    expect(result.items.map(item => [item.number, item.state])).toEqual([
      [7, 'closed'],
      [8, 'closed'],
    ])
    expect(Schema.decodeUnknownSync(pullRequestSummarySchema)(result.items[0])).toMatchObject({
      url: 'https://bitbucket.org/team/repo/pull-requests/7',
      author: 'author',
      headRefName: 'fix/reader',
      baseRefName: 'main',
      updatedAt: '2026-11-02T10:00:00.123Z',
      reviewDecision: '',
    })
  })

  it('maps a detail with the full head revision, diffstat files, general comments and participant votes', async () => {
    const harness = rig(request => {
      const path = request.url.pathname
      if (path.endsWith('/pullrequests/7')) return json(pullRequest)
      if (path.endsWith('/commit/abcdef012345')) return json({ hash: head })
      if (path.endsWith('/diffstat'))
        return json({
          size: 1,
          values: [{ status: 'modified', lines_added: 1, lines_removed: 0, new: { path: 'src/reader.ts' } }],
        })
      if (path.endsWith('/comments')) return json({ values: comments })
      return json({}, 404)
    })
    const detail = await harness.run(adapter => adapter.detail(target(), 7))
    const decoded = Schema.decodeUnknownSync(pullRequestDetailSchema)({
      ...detail,
      repository: 'team/repo',
      repositoryIdentity: expectedRepository,
    })
    expect(decoded).toMatchObject({
      headRevision: head,
      body: 'PR body',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      reviewDecision: 'APPROVED',
      changedFiles: 1,
      files: [{ path: 'src/reader.ts', additions: 1, deletions: 0 }],
      filesTruncated: false,
      reviewers: ['reviewer'],
      labels: [],
      comments: [{ id: '1', body: 'General note', author: 'author' }],
      reviews: [{ id: '{r-1}', author: 'reviewer', state: 'APPROVED' }],
    })
    expect(decoded.comments).toHaveLength(1)
  })

  it('cuts one file out of the pull request diff and reports binary files as unavailable', async () => {
    const harness = rig(() => new Response(DIFF, { status: 200, headers: { 'content-type': 'text/plain' } }))
    const one = await harness.run(adapter => adapter.diff(target(), 7, 'src/reader.ts'))
    expect(Schema.decodeUnknownSync(pullRequestDiffSchema)(one)).toEqual({
      available: true,
      truncated: false,
      patch: expect.stringContaining('@@ -10,2 +10,3 @@'),
    })
    expect(one.patch).not.toContain('src/a.ts')
    expect(harness.seen[0]?.url.href).toBe(API + '/pullrequests/7/diff')
    expect(await harness.run(adapter => adapter.diff(target(), 7, 'logo.png'))).toEqual({
      available: false,
      patch: '',
      truncated: false,
    })
    const whole = await harness.run(adapter => adapter.diff(target(), 7))
    expect(whole).toEqual({ available: true, patch: DIFF, truncated: false })
  })

  it('groups inline comments into threads by their root comment', async () => {
    const harness = rig(() => json({ values: comments }))
    const threads = await harness.run(adapter => adapter.threads(target(), 7))
    expect(Schema.decodeUnknownSync(pullRequestThreadsSchema)(threads)).toEqual({
      nextCursor: null,
      items: [
        {
          id: '2',
          path: 'src/reader.ts',
          line: 12,
          resolved: true,
          commentsTruncated: false,
          comments: [
            expect.objectContaining({ id: '2', body: 'Inline root', author: 'reviewer' }),
            expect.objectContaining({
              id: '3',
              body: 'Reply',
              url: 'https://bitbucket.org/team/repo/pull-requests/7#comment-3',
            }),
          ],
        },
      ],
    })
  })

  it('maps checks to buckets', async () => {
    const harness = rig(() =>
      json({
        values: [
          { key: 'ci', name: 'Pipeline', state: 'SUCCESSFUL', url: 'https://bitbucket.org/team/repo/pipelines/1' },
          { key: 'lint', state: 'FAILED', url: 'javascript:alert(1)' },
          { key: 'e2e', name: 'E2E', state: 'INPROGRESS' },
          { key: 'old', name: 'Old', state: 'STOPPED' },
        ],
      }),
    )
    const checks = await harness.run(adapter => adapter.checks(target(), 7))
    expect(
      Schema.decodeUnknownSync(pullRequestChecksSchema)(checks).items.map(item => [item.name, item.bucket, item.link]),
    ).toEqual([
      ['Pipeline', 'pass', 'https://bitbucket.org/team/repo/pipelines/1'],
      ['lint', 'fail', null],
      ['E2E', 'pending', null],
      ['Old', 'cancel', null],
    ])
  })

  it('posts inline review comments on the right side, the body, then the verdict', async () => {
    const harness = rig(() => json({}))
    await harness.run(adapter =>
      adapter.review(target({ token: Redacted.make('access-token') }), {
        projectId,
        number: 7,
        expectedRepository,
        verdict: 'approve',
        body: 'Looks good',
        headRevision: head,
        comments: [
          { path: 'src/reader.ts', line: 11, side: 'RIGHT', body: 'new side' },
          { path: 'src/reader.ts', line: 3, side: 'LEFT', body: 'old side' },
        ],
      }),
    )
    expect(
      harness.seen.map(request => [
        request.method,
        request.url.pathname.replace('/2.0/repositories/team/repo', ''),
        request.body,
      ]),
    ).toEqual([
      ['POST', '/pullrequests/7/comments', { content: { raw: 'new side' }, inline: { path: 'src/reader.ts', to: 11 } }],
      [
        'POST',
        '/pullrequests/7/comments',
        { content: { raw: 'old side' }, inline: { path: 'src/reader.ts', from: 3 } },
      ],
      ['POST', '/pullrequests/7/comments', { content: { raw: 'Looks good' } }],
      ['POST', '/pullrequests/7/approve', undefined],
    ])
  })

  it('replies only to a root inline comment of the pull request and resolves through the resolve endpoint', async () => {
    const harness = rig(request =>
      request.url.pathname.endsWith('/comments/3') ? json(comments[2]) : json(comments[1]),
    )
    const authed = target({ token: Redacted.make('access-token') })
    await harness.run(adapter =>
      adapter.reply(authed, { projectId, number: 7, expectedRepository, threadId: '2', body: 'Thanks' }),
    )
    expect(harness.seen.at(-1)).toMatchObject({
      method: 'POST',
      body: { content: { raw: 'Thanks' }, parent: { id: 2 } },
    })
    await harness.run(adapter =>
      adapter.resolveThread(authed, { projectId, number: 7, expectedRepository, threadId: '2', resolved: false }),
    )
    expect(harness.seen.at(-1)?.method).toBe('DELETE')
    expect(harness.seen.at(-1)?.url.href).toBe(API + '/pullrequests/7/comments/2/resolve')
    const refused = await harness.run(adapter =>
      Effect.flip(adapter.reply(authed, { projectId, number: 7, expectedRepository, threadId: '3', body: 'x' })),
    )
    expect(refused.code).toBe('not-found')
  })

  it('merges with the mapped strategy only while the head is current', async () => {
    const harness = rig(request => (request.method === 'GET' ? json(pullRequest) : json({})))
    const authed = target({ token: Redacted.make('access-token') })
    await harness.run(adapter =>
      adapter.action(authed, {
        projectId,
        number: 7,
        expectedRepository,
        action: 'merge',
        mergeMethod: 'merge',
        headRevision: head,
      }),
    )
    expect(harness.seen.at(-1)).toMatchObject({ method: 'POST', body: { merge_strategy: 'merge_commit' } })
    const stale = await harness.run(adapter =>
      Effect.flip(
        adapter.action(authed, {
          projectId,
          number: 7,
          expectedRepository,
          action: 'merge',
          headRevision: 'f'.repeat(40),
        }),
      ),
    )
    expect(stale.code).toBe('conflict')
  })

  it('creates with the head branch and refuses a create without one', async () => {
    const harness = rig(() => json({ id: 12 }, 201))
    const authed = target({ token: Redacted.make('access-token') })
    const request = { projectId, expectedRepository, title: 'New', body: 'Body', base: 'main', draft: true }
    expect(await harness.run(adapter => adapter.create(authed, { ...request, head: 'feature' }))).toBe(12)
    expect(harness.seen[0]?.body).toEqual({
      title: 'New',
      description: 'Body',
      source: { branch: { name: 'feature' } },
      destination: { branch: { name: 'main' } },
      draft: true,
    })
    expect((await harness.run(adapter => Effect.flip(adapter.create(authed, request)))).code).toBe('invalid-request')
  })

  it('reads a rejected token as signed out and refuses what Bitbucket cannot do', async () => {
    const harness = rig(() => json({ type: 'error' }, 401))
    const authed = target({ token: Redacted.make('expired') })
    expect((await harness.run(adapter => Effect.flip(adapter.detail(authed, 7)))).code).toBe('unauthenticated')
    const reads = harness.seen.length
    const reopen = await harness.run(adapter =>
      Effect.flip(adapter.action(authed, { projectId, number: 7, expectedRepository, action: 'reopen' })),
    )
    expect(reopen.code).toBe('unsupported')
    const labels = await harness.run(adapter =>
      Effect.flip(adapter.update(authed, { projectId, number: 7, expectedRepository, addLabels: ['bug'] })),
    )
    expect(labels.code).toBe('unsupported')
    expect(harness.seen).toHaveLength(reads)
  })
})
