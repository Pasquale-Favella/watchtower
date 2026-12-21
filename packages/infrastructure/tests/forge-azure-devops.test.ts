import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import type { ForgeTarget } from '@watchtower/core/ports/forge-pull-requests'
import { CommandRunner } from '@watchtower/core/ports/process'
import { recognizeForgeRemote } from '@watchtower/shared/schemas/forges'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import {
  pullRequestChecksSchema,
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
import * as Stream from 'effect/Stream'
import { describe, expect, it } from 'vitest'

import { lineEdits, makeAzureDevOpsAdapter, unifiedHunks } from '../src/workspace/forges/azure-devops.js'

const remote = recognizeForgeRemote('https://dev.azure.com/contoso/Fabrikam%20Fiber/_git/web%20app')
if (!remote) throw new Error('remote not recognized')
const forgeRemote = remote
const API = 'https://dev.azure.com/contoso/Fabrikam%20Fiber/_apis/git/repositories/web%20app'
const WEB = 'https://dev.azure.com/contoso/Fabrikam%20Fiber/_git/web%20app'
const head = 'a'.repeat(40)
const base = 'b'.repeat(40)
const expectedRepository = { kind: 'azure-devops' as const, host: 'dev.azure.com', nameWithOwner: remote.repository }
const scope = { projectId: 'project-test' as ProjectId }

function target(token: string | null = 'settings-pat'): ForgeTarget {
  return {
    ...forgeRemote,
    root: '/checkout',
    remoteName: 'origin',
    credentials: { enabled: true, account: null, token: token === null ? null : Redacted.make(token), email: null },
  }
}

const pullRequest = {
  pullRequestId: 42,
  title: 'Speed up the reader',
  description: 'Body text',
  status: 'active',
  isDraft: false,
  createdBy: { id: 'u1', displayName: 'Ada', uniqueName: 'ada@contoso.com' },
  creationDate: '2026-11-02T10:00:00Z',
  closedDate: null,
  sourceRefName: 'refs/heads/feature/reader',
  targetRefName: 'refs/heads/main',
  mergeStatus: 'succeeded',
  reviewers: [
    { id: 'r1', displayName: 'Grace', uniqueName: 'grace@contoso.com', vote: 10 },
    { id: 'r2', displayName: 'Team', uniqueName: '[Fabrikam]\\Team', vote: 0 },
  ],
  lastMergeSourceCommit: { commitId: head },
  lastMergeTargetCommit: { commitId: base },
  repository: { project: { id: 'project-guid' } },
}
const inlineThread = {
  id: 8,
  status: 'fixed',
  threadContext: { filePath: '/src/reader.ts', rightFileStart: { line: 12, offset: 1 } },
  comments: [
    { id: 1, content: 'Inline note', author: { displayName: 'Grace' }, publishedDate: '2026-11-03T01:00:00Z' },
    { id: 2, content: 'Voted', commentType: 'system', publishedDate: '2026-11-03T02:00:00Z' },
  ],
}
const threads = {
  value: [
    {
      id: 7,
      status: 'active',
      comments: [
        {
          id: 1,
          content: 'General remark',
          author: { uniqueName: 'grace@contoso.com' },
          publishedDate: '2026-11-03T00:00:00Z',
        },
      ],
    },
    inlineThread,
    { id: 9, status: 'active', comments: [{ id: 1, content: 'Grace voted 10', commentType: 'system' }] },
  ],
}

interface Seen {
  readonly method: string
  readonly url: string
  readonly authorization: string | null
  readonly body: unknown
}
type Route = (request: Seen) => { status?: number; body?: unknown } | undefined

function harness(
  route: Route,
  options: { env?: Record<string, string>; az?: { stdout: string; exitCode?: number } } = {},
) {
  const seen: Seen[] = []
  const commands: (readonly string[])[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const text = await request.text()
    const call: Seen = {
      method: request.method,
      url: request.url,
      authorization: request.headers.get('authorization'),
      body: text ? (JSON.parse(text) as unknown) : undefined,
    }
    seen.push(call)
    const answer = route(call) ?? { status: 404, body: { message: 'missing' } }
    return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
      status: answer.status ?? 200,
    })
  }) as typeof fetch
  const runner = CommandRunner.layerWithRunner(
    () => Effect.die('Unexpected run'),
    (command, args) =>
      Effect.sync(() => {
        commands.push([command, ...args])
        const answer = options.az ?? { stdout: '', exitCode: 1 }
        const stdout = Stream.make(new TextEncoder().encode(answer.stdout))
        return {
          pid: 1,
          exitCode: Effect.succeed(answer.exitCode ?? 0),
          isRunning: Effect.succeed(false),
          stdout,
          stderr: Stream.empty,
          all: stdout,
          kill: Effect.void,
        }
      }),
  )
  const http = FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchImpl)))
  const adapter = Effect.runSync(
    makeAzureDevOpsAdapter.pipe(
      Effect.provide(Layer.mergeAll(runner, NodeFileSystem.layer, http)),
      Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: options.env ?? {} })),
    ),
  )
  return { adapter, seen, commands }
}

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)
const failure = <A, E extends { readonly code: string }>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.flip,
      Effect.map(error => error.code),
    ),
  )
const path = (call: Seen) => decodeURIComponent(new URL(call.url).pathname)
const basic = (token: string) => `Basic ${Buffer.from(`:${token}`).toString('base64')}`

describe('Azure DevOps pull requests', () => {
  it('prefers the saved token, then AZURE_DEVOPS_EXT_PAT, then the Azure CLI login', async () => {
    const route: Route = () => ({ body: { defaultBranch: 'refs/heads/main' } })
    const saved = harness(route, { env: { AZURE_DEVOPS_EXT_PAT: 'env-pat' } })
    expect(await run(saved.adapter.repository(target('settings-pat')))).toEqual({ defaultBranch: 'main' })
    expect(saved.seen[0]?.authorization).toBe(basic('settings-pat'))
    expect(saved.seen[0]?.url).toBe(`${API}?api-version=7.1`)

    const environment = harness(route, { env: { AZURE_DEVOPS_EXT_PAT: 'env-pat' } })
    await run(environment.adapter.repository(target(null)))
    expect(environment.seen[0]?.authorization).toBe(basic('env-pat'))
    expect(environment.commands).toEqual([])

    const cli = harness(route, { az: { stdout: 'cli-token\n' } })
    await run(cli.adapter.repository(target(null)))
    await run(cli.adapter.repository(target(null)))
    expect(cli.seen.map(call => call.authorization)).toEqual(['Bearer cli-token', 'Bearer cli-token'])
    // One CLI call serves both requests.
    expect(cli.commands).toEqual([
      [
        'az',
        'account',
        'get-access-token',
        '--resource',
        '499b84ac-1321-427f-aa17-267ca6975798',
        '--query',
        'accessToken',
        '-o',
        'tsv',
      ],
    ])
  })

  it('reads as signed out without any credential, on a 401 and on the 203 sign-in page', async () => {
    const none = harness(() => ({ body: {} }))
    expect(await failure(none.adapter.repository(target(null)))).toBe('unauthenticated')
    expect(none.seen).toEqual([])
    const rejected = harness(() => ({ status: 401, body: { message: 'denied' } }))
    expect(await failure(rejected.adapter.repository(target()))).toBe('unauthenticated')
    const signIn = harness(() => ({ status: 203, body: {} }))
    expect(await failure(signIn.adapter.repository(target()))).toBe('unauthenticated')
  })

  it('lists pull requests with the mapped status, the current branch and a title filter', async () => {
    const other = { ...pullRequest, pullRequestId: 43, title: 'Unrelated', status: 'completed', reviewers: [] }
    const rig = harness(() => ({ body: { value: [pullRequest, other] } }))
    const result = await run(
      rig.adapter.list(
        target(),
        { ...scope, state: 'merged', currentBranchOnly: true, query: 'reader' },
        'feature/reader',
      ),
    )
    const call = rig.seen[0]
    if (!call) throw new Error('no request')
    const url = new URL(call.url)
    expect(path(call)).toBe('/contoso/Fabrikam Fiber/_apis/git/repositories/web app/pullrequests')
    expect(url.searchParams.get('searchCriteria.status')).toBe('completed')
    expect(url.searchParams.get('searchCriteria.sourceRefName')).toBe('refs/heads/feature/reader')
    expect(url.searchParams.get('$top')).toBe('100')
    expect(result.truncated).toBe(false)
    expect(result.items).toEqual([
      {
        number: 42,
        title: 'Speed up the reader',
        url: `${WEB}/pullrequest/42`,
        state: 'open',
        isDraft: false,
        author: 'ada@contoso.com',
        headRefName: 'feature/reader',
        baseRefName: 'main',
        updatedAt: '2026-11-02T10:00:00Z',
        additions: 0,
        deletions: 0,
        reviewDecision: 'APPROVED',
      },
    ])
    for (const item of result.items) Schema.decodeUnknownSync(pullRequestSummarySchema)(item)
  })

  it('assembles a detail from the pull request, its iteration changes, threads, labels and votes', async () => {
    const rig = harness(call => {
      const p = path(call)
      if (p.endsWith('/pullrequests/42')) return { body: pullRequest }
      if (p.endsWith('/pullrequests/42/iterations'))
        return {
          body: {
            value: [{ id: 2, sourceRefCommit: { commitId: head }, commonRefCommit: { commitId: base } }, { id: 1 }],
          },
        }
      if (p.endsWith('/pullrequests/42/iterations/2/changes'))
        return {
          body: {
            changeEntries: [
              { changeType: 'edit', item: { path: '/src/reader.ts', gitObjectType: 'blob' } },
              { changeType: 'add', item: { path: '/src', isFolder: true, gitObjectType: 'tree' } },
              { changeType: 'rename', sourceServerItem: '/old.ts', item: { path: '/new.ts' } },
            ],
          },
        }
      if (p.endsWith('/pullrequests/42/threads')) return { body: threads }
      if (p.endsWith('/pullrequests/42/labels'))
        return {
          body: {
            value: [
              { name: 'perf', active: true },
              { name: 'gone', active: false },
            ],
          },
        }
      return undefined
    })
    const detail = await run(rig.adapter.detail(target(), 42))
    expect(detail).toMatchObject({
      number: 42,
      body: 'Body text',
      headRevision: head,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      changedFiles: 2,
      files: [
        { path: 'src/reader.ts', additions: 0, deletions: 0 },
        { path: 'new.ts', additions: 0, deletions: 0 },
      ],
      filesTruncated: false,
      labels: ['perf'],
      reviewers: ['grace@contoso.com', '[Fabrikam]\\Team'],
      comments: [
        {
          id: '7-1',
          author: 'grace@contoso.com',
          body: 'General remark',
          url: `${WEB}/pullrequest/42?discussionId=7`,
        },
      ],
      reviews: [{ id: 'r1', author: 'grace@contoso.com', state: 'APPROVED', submittedAt: null }],
    })
    expect(rig.seen.every(call => new URL(call.url).searchParams.get('api-version') === '7.1')).toBe(true)
  })

  it('maps inline threads with their resolution and line', async () => {
    const rig = harness(() => ({ body: threads }))
    const result = await run(rig.adapter.threads(target(), 42))
    expect(result).toEqual({
      items: [
        {
          id: '8',
          path: 'src/reader.ts',
          line: 12,
          resolved: true,
          commentsTruncated: false,
          comments: [
            {
              id: '8-1',
              author: 'Grace',
              body: 'Inline note',
              url: `${WEB}/pullrequest/42?discussionId=8`,
              createdAt: '2026-11-03T01:00:00Z',
            },
          ],
        },
      ],
      nextCursor: null,
    })
    Schema.decodeUnknownSync(pullRequestThreadsSchema)(result)
  })

  it('keeps the latest status per context and adds build policies', async () => {
    const rig = harness(call => {
      const p = path(call)
      if (p.endsWith('/statuses'))
        return {
          body: {
            value: [
              { id: 1, state: 'pending', context: { genre: 'ci', name: 'lint' } },
              { id: 2, state: 'succeeded', context: { genre: 'ci', name: 'lint' }, targetUrl: 'https://ci.example/1' },
              { id: 3, state: 'failed', context: { name: 'tests' }, targetUrl: 'not a url' },
            ],
          },
        }
      if (p.endsWith('/pullrequests/42')) return { body: pullRequest }
      if (p.endsWith('/policy/evaluations'))
        return {
          body: {
            value: [
              {
                status: 'running',
                context: { buildId: 77 },
                configuration: {
                  type: { id: '0609b952-1397-4640-95ec-e00a01b2c241', displayName: 'Build' },
                  settings: { displayName: 'PR build' },
                },
              },
              {
                status: 'approved',
                configuration: {
                  type: { id: 'fa4e907d-c16b-4a4c-9dfa-4906e5d171dd', displayName: 'Minimum reviewers' },
                },
              },
            ],
          },
        }
      return undefined
    })
    const result = await run(rig.adapter.checks(target(), 42))
    const policy = rig.seen.find(call => path(call).endsWith('/policy/evaluations'))
    expect(policy && new URL(policy.url).searchParams.get('artifactId')).toBe(
      'vstfs:///CodeReview/CodeReviewId/project-guid/42',
    )
    expect(result.items).toEqual([
      { name: 'ci/lint', state: 'SUCCEEDED', bucket: 'pass', link: 'https://ci.example/1', workflow: 'ci' },
      { name: 'tests', state: 'FAILED', bucket: 'fail', link: null, workflow: '' },
      {
        name: 'PR build',
        state: 'RUNNING',
        bucket: 'pending',
        link: 'https://dev.azure.com/contoso/Fabrikam%20Fiber/_build/results?buildId=77',
        workflow: 'Build',
      },
    ])
    Schema.decodeUnknownSync(pullRequestChecksSchema)(result)
  })

  it('computes one file patch from the merge base and head contents', async () => {
    const before = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'].join('\n') + '\n'
    const after = ['one', 'two', 'three', 'four', 'FIVE', 'six', 'seven', 'eight', 'nine', 'ten'].join('\n') + '\n'
    const rig = harness(call => {
      const p = path(call)
      const url = new URL(call.url)
      if (p.endsWith('/pullrequests/42')) return { body: pullRequest }
      if (p.endsWith('/iterations'))
        return {
          body: { value: [{ id: 3, sourceRefCommit: { commitId: head }, commonRefCommit: { commitId: base } }] },
        }
      if (p.endsWith('/iterations/3/changes'))
        return { body: { changeEntries: [{ changeType: 'edit', item: { path: '/src/reader.ts' } }] } }
      if (p.endsWith('/items') && url.searchParams.get('path') === '/src/reader.ts') {
        const version = url.searchParams.get('versionDescriptor.version')
        return { body: { content: version === head ? after : before, contentMetadata: { isBinary: false } } }
      }
      return undefined
    })
    const diff = await run(rig.adapter.diff(target(), 42, 'src/reader.ts'))
    expect(diff).toEqual({
      available: true,
      truncated: false,
      patch: [
        'diff --git a/src/reader.ts b/src/reader.ts',
        '--- a/src/reader.ts',
        '+++ b/src/reader.ts',
        '@@ -2,8 +2,9 @@',
        ' two',
        ' three',
        ' four',
        '-five',
        '+FIVE',
        ' six',
        ' seven',
        ' eight',
        ' nine',
        '+ten',
      ].join('\n'),
    })
    Schema.decodeUnknownSync(pullRequestDiffSchema)(diff)
    expect(await run(rig.adapter.diff(target(), 42))).toEqual({ available: false, patch: '', truncated: false })
  })

  it('diffs lines into separate hunks and refuses past the edit budget', () => {
    const before = Array.from({ length: 30 }, (_, index) => `line ${index}`)
    const after = before.map((line, index) => (index === 2 || index === 25 ? `${line}!` : line))
    const hunks = unifiedHunks(lineEdits(before, after, 100) ?? [])
    expect(hunks.map(hunk => hunk.split('\n')[0])).toEqual(['@@ -1,6 +1,6 @@', '@@ -23,7 +23,7 @@'])
    expect(unifiedHunks(lineEdits([], ['a', 'b'], 10) ?? [])).toEqual(['@@ -0,0 +1,2 @@\n+a\n+b'])
    expect(lineEdits(['a', 'b', 'c'], ['x', 'y', 'z'], 2)).toBeNull()
  })

  it('posts a review as threads with inline context, then votes as the signed-in identity', async () => {
    const rig = harness(call => {
      const p = path(call)
      if (p === '/contoso/_apis/connectionData') return { body: { authenticatedUser: { id: 'me-guid' } } }
      if (p.endsWith('/iterations')) return { body: { value: [{ id: 4 }] } }
      return { body: {} }
    })
    await run(
      rig.adapter.review(target(), {
        ...scope,
        number: 42,
        expectedRepository,
        verdict: 'request-changes',
        body: 'Please rework',
        headRevision: head,
        comments: [{ path: 'src/reader.ts', line: 5, side: 'LEFT', body: 'Why?' }],
      }),
    )
    const writes = rig.seen.filter(call => call.method !== 'GET')
    expect(writes.map(call => [call.method, path(call).replace(/^.*\/web app/, '')])).toEqual([
      ['POST', '/pullrequests/42/threads'],
      ['POST', '/pullrequests/42/threads'],
      ['PUT', '/pullrequests/42/reviewers/me-guid'],
    ])
    expect(writes[0]?.body).toEqual({
      comments: [{ parentCommentId: 0, content: 'Please rework', commentType: 1 }],
      status: 1,
    })
    expect(writes[1]?.body).toMatchObject({
      threadContext: {
        filePath: '/src/reader.ts',
        leftFileStart: { line: 5, offset: 1 },
        leftFileEnd: { line: 5, offset: 1 },
      },
      pullRequestThreadContext: { iterationContext: { firstComparingIteration: 1, secondComparingIteration: 4 } },
    })
    expect(writes[2]?.body).toEqual({ vote: -10 })
  })

  it('merges with the head revision guard and the chosen strategy', async () => {
    const rig = harness(() => ({ body: {} }))
    const request = { ...scope, number: 42, expectedRepository }
    await run(rig.adapter.action(target(), { ...request, action: 'merge', mergeMethod: 'merge', headRevision: head }))
    expect(rig.seen[0]).toMatchObject({
      method: 'PATCH',
      body: {
        status: 'completed',
        lastMergeSourceCommit: { commitId: head },
        completionOptions: { mergeStrategy: 'noFastForward' },
      },
    })
    expect(await failure(rig.adapter.action(target(), { ...request, action: 'update-branch' }))).toBe('unsupported')
  })

  it('verifies a thread belongs to the pull request before resolving or replying', async () => {
    const rig = harness(call =>
      path(call).endsWith('/pullrequests/42/threads/8') && call.method === 'GET'
        ? { body: inlineThread }
        : call.method === 'GET'
          ? undefined
          : { body: {} },
    )
    const request = { ...scope, number: 42, expectedRepository }
    await run(rig.adapter.resolveThread(target(), { ...request, threadId: '8', resolved: true }))
    expect(rig.seen.at(-1)).toMatchObject({ method: 'PATCH', body: { status: 2 } })
    await run(rig.adapter.reply(target(), { ...request, threadId: '8', body: 'Thanks' }))
    expect(rig.seen.at(-1)).toMatchObject({
      method: 'POST',
      body: { parentCommentId: 1, content: 'Thanks', commentType: 1 },
    })
    expect(await failure(rig.adapter.resolveThread(target(), { ...request, threadId: '9', resolved: true }))).toBe(
      'not-found',
    )
    expect(await failure(rig.adapter.reply(target(), { ...request, threadId: 'PRRT_x', body: 'hi' }))).toBe('not-found')
  })

  it('adds and removes labels and reviewers after resolving every reviewer', async () => {
    const rig = harness(call => {
      const p = path(call)
      if (p.endsWith('/pullrequests/42') && call.method === 'GET') return { body: pullRequest }
      if (p === '/contoso/_apis/identities')
        return { body: { value: [{ id: 'new-guid', properties: { Mail: { $value: 'lin@contoso.com' } } }] } }
      return { body: {} }
    })
    await run(
      rig.adapter.update(target(), {
        ...scope,
        number: 42,
        expectedRepository,
        title: 'Renamed',
        addLabels: ['perf'],
        addReviewers: ['lin@contoso.com'],
        removeReviewers: ['Grace'],
      }),
    )
    const writes = rig.seen.filter(call => call.method !== 'GET')
    expect(writes.map(call => [call.method, path(call).replace(/^.*\/web app/, ''), call.body])).toEqual([
      ['PATCH', '/pullrequests/42', { title: 'Renamed' }],
      ['POST', '/pullrequests/42/labels', { name: 'perf' }],
      ['PUT', '/pullrequests/42/reviewers/new-guid', { vote: 0 }],
      ['DELETE', '/pullrequests/42/reviewers/r1', undefined],
    ])
    expect(
      await failure(
        rig.adapter.update(target(), { ...scope, number: 42, expectedRepository, removeReviewers: ['nobody'] }),
      ),
    ).toBe('invalid-request')
  })

  it('removes a label through a body-less 204 answer', async () => {
    const rig = harness(() => ({ status: 204 }))
    await run(rig.adapter.update(target(), { ...scope, number: 42, expectedRepository, removeLabels: ['perf'] }))
    expect(rig.seen[0]).toMatchObject({ method: 'DELETE' })
    expect(decodeURIComponent(rig.seen[0]?.url ?? '')).toMatch(/\/pullrequests\/42\/labels\/perf\?api-version=7\.1$/)
  })

  it('creates a pull request from the head branch and requires one', async () => {
    const rig = harness(() => ({ status: 201, body: { pullRequestId: 51 } }))
    const request = { ...scope, expectedRepository, title: 'New', body: 'Text', base: 'main', draft: true }
    expect(await run(rig.adapter.create(target(), { ...request, head: 'feature/x' }))).toBe(51)
    expect(rig.seen[0]?.body).toEqual({
      sourceRefName: 'refs/heads/feature/x',
      targetRefName: 'refs/heads/main',
      title: 'New',
      description: 'Text',
      isDraft: true,
    })
    expect(await failure(rig.adapter.create(target(), request))).toBe('invalid-request')
  })
})
