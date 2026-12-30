import { NodeServices } from '@effect/platform-node'
import { WorkspaceProjects } from '@watchtower/core/application/commands/workspace-projects'
import { WorkspacePullRequests } from '@watchtower/core/ports/workspace-pull-requests'
import { PromptAttachments } from '@watchtower/infrastructure/workspace/prompt-attachments'
import { WorkspaceRpcGroup } from '@watchtower/shared/rpc/workspace'
import { promptContextSearchResultSchema } from '@watchtower/shared/schemas/prompt-context'
import { projectIdSchema, workspaceCheckoutIdSchema } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceProjectRegistration } from '@watchtower/shared/schemas/workspace-projects'
import type { WorkspacePullRequestSummary } from '@watchtower/shared/schemas/workspace-pull-requests'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as Schema from 'effect/Schema'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { expect, it } from 'vitest'

import { workspaceHandlers } from '../src/rpc/workspace-handlers.js'
import { WorkspaceHost, type WorkspaceHostStatus, WorkspacePromptCatalogs } from '../src/workspace/host.js'

const projectId = projectIdSchema.make('project')
const checkoutId = workspaceCheckoutIdSchema.make('checkout')

function pullRequest(number: number): WorkspacePullRequestSummary {
  return {
    number,
    title: `Change ${number}`,
    url: `https://github.com/fixture/repo/pull/${number}`,
    state: 'open',
    isDraft: false,
    author: 'fixture',
    headRefName: 'change',
    baseRefName: 'main',
    updatedAt: '2026-11-09T00:00:00Z',
    additions: 1,
    deletions: 0,
    reviewDecision: '',
  }
}

it.each(['', 'rvw'])(
  'searches new-chat skills with long metadata through real RPC codecs for query %s',
  async query => {
    const roots: string[] = []
    let executions = 0
    const store = {
      getProject: () =>
        Effect.succeed({
          project: { id: projectId },
          mainCheckout: { id: checkoutId, path: 'checkout-root' },
          otherCheckouts: [],
        }),
      listProjects: () => Effect.succeed({ items: [], nextAfterId: null }),
    } as unknown as WorkspaceHost['Service']['store']
    const host = Layer.effect(
      WorkspaceHost,
      Effect.gen(function* () {
        return WorkspaceHost.of({
          store,
          ensureOpen: Effect.void,
          withExecution: () =>
            Effect.sync(() => {
              executions++
              throw new Error('Prompt search must not execute a turn')
            }),
          status: yield* SubscriptionRef.make<WorkspaceHostStatus>({ state: 'ready', ownerEpoch: 1 }),
          eventHighWatermark: yield* SubscriptionRef.make(0),
          chatActivity: yield* SubscriptionRef.make(0),
          finishedRuns: yield* SubscriptionRef.make(0),
          deadOutboxEntries: yield* SubscriptionRef.make(0),
        })
      }),
    )
    const attachments = Layer.mock(PromptAttachments)({
      search: () => Effect.succeed({ items: [], truncated: false }),
    })
    const pulls = {
      list: () => Effect.succeed({ items: [pullRequest(122)], truncated: false }),
      detail: (_root: string, number: number) => Effect.succeed(pullRequest(number)),
    } as unknown as WorkspacePullRequests['Service']
    const runtime = ManagedRuntime.make(
      workspaceHandlers({
        prepareScratchProject: () =>
          Effect.succeed({ mainCheckout: { path: 'managed-scratch' } } as WorkspaceProjectRegistration),
      }).pipe(
        Layer.provide(host),
        Layer.provide(attachments),
        Layer.provide(
          Layer.succeed(
            WorkspacePromptCatalogs,
            WorkspacePromptCatalogs.of({
              discover: (_connection, root) => {
                roots.push(root)
                return Effect.succeed({
                  skills: [
                    { name: 'review', scope: 'repo', enabled: true, description: 'Review this change '.repeat(40) },
                    { name: 'tools:nested-review', scope: 'app', enabled: true, description: 'Nested plugin review' },
                    { name: 'system-review', scope: 'system', enabled: true },
                  ],
                  skillsComplete: true,
                  commands: [],
                })
              },
            }),
          ),
        ),
        Layer.provide(
          Layer.succeed(WorkspaceProjects, {
            register: () => Effect.die('unused'),
            initializeGit: () => Effect.die('unused'),
          }),
        ),
        Layer.provide(Layer.succeed(WorkspacePullRequests, pulls)),
        Layer.provide(NodeServices.layer),
      ),
    )
    try {
      const result = await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* RpcTest.makeClient(WorkspaceRpcGroup)
            const skills = yield* client['workspace:searchPromptContext']({
              kind: 'command',
              connectionId: 'fixture',
              query,
            })
            const prs = yield* client['workspace:searchPromptContext']({ kind: 'pullRequest', projectId, query: '12' })
            return { skills, prs }
          }),
        ),
      )
      expect(() => Schema.decodeUnknownSync(promptContextSearchResultSchema)(result.skills)).not.toThrow()
      expect(result.skills.items).toContainEqual({
        kind: 'providerSkill',
        path: 'review',
        label: 'review',
        scope: 'repo',
        description: 'Review this change '.repeat(40).slice(0, 512),
      })
      expect(result.skills.items.find(item => item.label === 'tools:nested-review')?.scope).toBe('app')
      expect(result.skills.items.find(item => item.label === 'system-review')?.scope).toBe('system')
      expect(roots).toEqual(['managed-scratch'])
      expect(result.prs.items.map(item => item.label)).toEqual(['#12', '#122'])
      expect(executions).toBe(0)
    } finally {
      await runtime.dispose()
    }
  },
)
