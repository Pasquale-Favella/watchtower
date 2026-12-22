import {
  type ForgePullRequestAdapter,
  ForgePullRequestAdapters,
  type ForgeTarget,
} from '@watchtower/core/ports/forge-pull-requests'
import { CommandRunner } from '@watchtower/core/ports/process'
import { WorkspacePullRequests } from '@watchtower/core/ports/workspace-pull-requests'
import { WorkspacePullRequestsLive } from '@watchtower/infrastructure/workspace/pull-requests'
import { FORGE_KINDS, type ForgeKind } from '@watchtower/shared/schemas/forges'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import { describe, expect, it } from 'vitest'

import { sourceControlSettingsMemoryLayer } from '../src/source-control-settings-store.js'

const projectId = 'project-test' as ProjectId
const head = 'b'.repeat(40)

function fakeAdapter(
  kind: ForgeKind,
  calls: { kind: ForgeKind; op: string; target: ForgeTarget }[],
): ForgePullRequestAdapter {
  const record = (op: string) => (target: ForgeTarget) => Effect.sync(() => calls.push({ kind, op, target }))
  const detail = {
    number: 3,
    title: 'Change',
    url: 'https://example.invalid/3',
    state: 'open' as const,
    isDraft: false,
    author: null,
    headRefName: 'feature',
    baseRefName: 'main',
    updatedAt: '2026-12-01T00:00:00Z',
    additions: 0,
    deletions: 0,
    reviewDecision: '',
    body: '',
    headRevision: head,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    changedFiles: 0,
    files: [],
    filesTruncated: false,
    labels: [],
    assignees: [],
    reviewers: [],
    comments: [],
    reviews: [],
  }
  return {
    kind,
    repository: target => record('repository')(target).pipe(Effect.as({ defaultBranch: 'main' })),
    list: target => record('list')(target).pipe(Effect.as({ items: [], truncated: false })),
    detail: target => record('detail')(target).pipe(Effect.as(detail)),
    checks: target => record('checks')(target).pipe(Effect.as({ items: [], truncated: false })),
    diff: target => record('diff')(target).pipe(Effect.as({ available: false, patch: '', truncated: false })),
    threads: target => record('threads')(target).pipe(Effect.as({ items: [], nextCursor: null })),
    comment: target => record('comment')(target).pipe(Effect.asVoid),
    review: target => record('review')(target).pipe(Effect.asVoid),
    reply: target => record('reply')(target).pipe(Effect.asVoid),
    resolveThread: target => record('resolveThread')(target).pipe(Effect.asVoid),
    action: target => record('action')(target).pipe(Effect.asVoid),
    update: target => record('update')(target).pipe(Effect.asVoid),
    create: target => record('create')(target).pipe(Effect.as(3)),
  }
}

function rig(remotes: string, settings?: object) {
  const calls: { kind: ForgeKind; op: string; target: ForgeTarget }[] = []
  const runner = CommandRunner.layerWithRunner(
    () => Effect.die('Unexpected unbounded run'),
    (_command, args) =>
      Effect.sync(() => {
        const stdout = args[0] === 'config' ? remotes : 'feature\n'
        const bytes = Stream.make(new TextEncoder().encode(stdout))
        return {
          pid: 1,
          exitCode: Effect.succeed(0),
          isRunning: Effect.succeed(false),
          stdout: bytes,
          stderr: Stream.empty,
          all: bytes,
          kill: Effect.void,
        }
      }),
  )
  const adapters = Layer.succeed(
    ForgePullRequestAdapters,
    Object.fromEntries(FORGE_KINDS.map(kind => [kind, fakeAdapter(kind, calls)])) as Record<
      ForgeKind,
      ForgePullRequestAdapter
    >,
  )
  const layer = WorkspacePullRequestsLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        runner,
        adapters,
        sourceControlSettingsMemoryLayer(settings ? JSON.stringify(settings) : undefined),
      ),
    ),
  )
  return {
    calls,
    run: <A, E>(use: (service: WorkspacePullRequests['Service']) => Effect.Effect<A, E>) =>
      Effect.runPromise(Effect.flatMap(WorkspacePullRequests, use).pipe(Effect.provide(layer))),
    fail: <A>(use: (service: WorkspacePullRequests['Service']) => Effect.Effect<A, { readonly code: string }>) =>
      Effect.runPromise(
        Effect.flatMap(WorkspacePullRequests, service => Effect.flip(use(service))).pipe(
          Effect.map(error => error.code),
          Effect.provide(layer),
        ),
      ),
  }
}

describe('pull request routing', () => {
  it('sends each checkout to the forge its origin remote points at', async () => {
    const test = rig('remote.upstream.url git@github.com:a/b.git\nremote.origin.url https://gitlab.com/group/sub/app\n')
    const list = await test.run(service => service.list('/checkout', { projectId }))
    expect(list.repositoryIdentity).toEqual({ kind: 'gitlab', host: 'gitlab.com', nameWithOwner: 'group/sub/app' })
    expect(list).toMatchObject({
      currentBranch: 'feature',
      defaultBranch: 'main',
      repositoryUrl: 'https://gitlab.com/group/sub/app',
    })
    expect(test.calls.map(call => `${call.kind}:${call.op}`)).toEqual(['gitlab:repository', 'gitlab:list'])
  })

  it('routes a self-hosted host with the forge and credentials configured in Settings', async () => {
    const test = rig('remote.origin.url git@git.corp.example:team/app.git\n', {
      version: 1,
      forges: { github: { hosts: { 'git.corp.example': { enabled: true, account: 'me' } } } },
    })
    await test.run(service => service.detail('/checkout', 3))
    expect(test.calls[0]).toMatchObject({
      kind: 'github',
      op: 'detail',
      target: { host: 'git.corp.example', repository: 'team/app', credentials: { account: 'me', token: null } },
    })
  })

  it('refuses a host turned off in Settings and a remote on no supported forge', async () => {
    const disabled = rig('remote.origin.url https://github.com/a/b\n', {
      version: 1,
      forges: { github: { hosts: { 'github.com': { enabled: false } } } },
    })
    expect(await disabled.fail(service => service.list('/checkout', { projectId }))).toBe('disabled')
    const unknown = rig('remote.origin.url https://git.unknown.example/a/b\n')
    expect(await unknown.fail(service => service.list('/checkout', { projectId }))).toBe('unsupported')
    expect(disabled.calls).toEqual([])
  })

  it('refuses a change aimed at another repository than the one the checkout now resolves to', async () => {
    const test = rig('remote.origin.url https://github.com/a/b\n')
    const code = await test.fail(service =>
      service.comment('/checkout', {
        projectId,
        number: 3,
        body: 'hi',
        expectedRepository: { kind: 'gitlab', host: 'github.com', nameWithOwner: 'a/b' },
      }),
    )
    expect(code).toBe('conflict')
    expect(test.calls).toEqual([])
  })

  it('refuses operations outside the forge capabilities before calling the adapter', async () => {
    const test = rig('remote.origin.url git@bitbucket.org:ws/repo.git\n')
    const expectedRepository = { kind: 'bitbucket' as const, host: 'bitbucket.org', nameWithOwner: 'ws/repo' }
    const codes = await Promise.all([
      test.fail(service =>
        service.update('/checkout', { projectId, number: 3, expectedRepository, addLabels: ['bug'] }),
      ),
      test.fail(service => service.action('/checkout', { projectId, number: 3, expectedRepository, action: 'reopen' })),
    ])
    expect(codes).toEqual(['unsupported', 'unsupported'])
    expect(test.calls).toEqual([])
  })

  it('reads a pull request by URL without a checkout, with the credentials of its host', async () => {
    const settings = {
      version: 1,
      forges: { github: { hosts: { 'git.corp.example': { enabled: true, account: 'me' } } } },
    }
    const test = rig('', settings)
    const summary = await test.run(service => service.byUrl('https://git.corp.example/team/app/pull/3'))
    expect(summary).toMatchObject({ number: 3, state: 'open' })
    expect(test.calls).toMatchObject([
      { kind: 'github', op: 'detail', target: { repository: 'team/app', credentials: { account: 'me' } } },
    ])
  })

  it('contacts no forge for a URL on an unknown or disabled host', async () => {
    const test = rig('', { version: 1, forges: { github: { hosts: { 'github.com': { enabled: false } } } } })
    expect(await test.fail(service => service.byUrl('https://github.com/a/b/pull/3'))).toBe('disabled')
    expect(await test.fail(service => service.byUrl('https://gitlab.unknown.example/a/b/-/merge_requests/3'))).toBe(
      'unsupported',
    )
    expect(test.calls).toEqual([])
  })

  it('checks the head revision before a review reaches the forge', async () => {
    const test = rig('remote.origin.url https://github.com/a/b\n')
    const expectedRepository = { kind: 'github' as const, host: 'github.com', nameWithOwner: 'a/b' }
    const stale = await test.fail(service =>
      service.review('/checkout', {
        projectId,
        number: 3,
        expectedRepository,
        verdict: 'approve',
        body: '',
        headRevision: 'c'.repeat(40),
      }),
    )
    expect(stale).toBe('conflict')
    expect(test.calls.map(call => call.op)).toEqual(['detail'])
  })
})
