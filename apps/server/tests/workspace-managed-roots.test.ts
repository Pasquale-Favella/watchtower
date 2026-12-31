import { join } from 'node:path'

import { SCRATCH_PROJECT_ID } from '@watchtower/core/application/commands/scratch-checkouts'
import { CheckoutInspection } from '@watchtower/core/ports/checkout-inspection'
import { WorkspaceCheckouts } from '@watchtower/core/ports/workspace-checkouts'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import type { ProjectId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import { type WorkspaceProjectDetail, WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { ChildProcessSpawner } from 'effect/process/ChildProcessSpawner'
import * as SubscriptionRef from 'effect/SubscriptionRef'

import { COACH_PROJECT_ID } from '../src/workspace/coach-project.js'
import { DIRECTOR_PROJECT_ID } from '../src/workspace/director-project.js'
import { WorkspaceHost, type WorkspaceHostStatus } from '../src/workspace/host.js'
import {
  isWithinRoot,
  managedProjectGitRefusal,
  withoutManagedProjectGit,
  withoutManagedRootGit,
} from '../src/workspace/managed-roots.js'
import { resolveGitCheckoutPath, resolveRegisteredCheckout } from '../src/workspace/registered-checkouts.js'

const scratchRoot = join('/data', 'workspace', 'scratch')
const projectId = 'project-1' as ProjectId
const mainId = 'checkout-main' as WorkspaceCheckoutId

const detail = (overrides: {
  readonly path: string
  readonly isScratch?: boolean
  readonly isCoach?: boolean
  readonly archivedAt?: string
  readonly kind?: 'git' | 'directory'
}) =>
  ({
    project: {
      id: projectId,
      isScratch: overrides.isScratch ?? false,
      isCoach: overrides.isCoach ?? false,
      archivedAt: overrides.archivedAt ?? null,
    },
    mainCheckout: { id: mainId, path: overrides.path, kind: overrides.kind ?? 'git', archivedAt: null },
    otherCheckouts: [],
  }) as unknown as WorkspaceProjectDetail

const notFound = new WorkspaceStoreError({ code: 'not-found', message: 'Not found.' })

describe('managed roots', () => {
  it('treats the root and paths below it as inside, siblings as outside', () => {
    expect(isWithinRoot(scratchRoot, scratchRoot)).toBe(true)
    expect(isWithinRoot(scratchRoot, join(scratchRoot, 'task-1'))).toBe(true)
    expect(isWithinRoot(scratchRoot, join('/data', 'workspace', 'scratch-other'))).toBe(false)
    expect(isWithinRoot(scratchRoot, join('/data', 'repo'))).toBe(false)
  })

  it.effect('refuses Git inspection below the No project root and passes other paths through', () =>
    Effect.gen(function* () {
      const store = yield* WorkspaceStore
      const inspection = withoutManagedRootGit(store, yield* CheckoutInspection)
      const refused = yield* Effect.flip(inspection.branches(join(scratchRoot, 'task-1')))
      expect(refused).toMatchObject({
        code: 'not-repository',
        message: 'Git inspection is unavailable for No project.',
      })
      expect(yield* inspection.branches(join('/data', 'repo'))).toEqual(['main'])
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(WorkspaceStore)({
            getProject: id =>
              id === SCRATCH_PROJECT_ID
                ? Effect.succeed(detail({ path: scratchRoot, isScratch: true }))
                : Effect.fail(notFound),
          }),
          Layer.mock(CheckoutInspection)({ branches: () => Effect.succeed(['main'] as never) }),
        ),
      ),
    ),
  )

  it.effect('reports an unreadable managed root as unavailable instead of inspecting', () =>
    Effect.gen(function* () {
      const inspection = withoutManagedRootGit(yield* WorkspaceStore, yield* CheckoutInspection)
      const refused = yield* Effect.flip(inspection.commits(join('/data', 'repo')))
      expect(refused).toMatchObject({ code: 'unavailable', message: 'Cannot check the No project root.' })
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(WorkspaceStore)({
            getProject: () => Effect.fail(new WorkspaceStoreError({ code: 'database-unavailable', message: 'Down.' })),
          }),
          Layer.mock(CheckoutInspection)({}),
        ),
      ),
    ),
  )

  it.effect('refuses branch and worktree operations for managed Projects only', () =>
    Effect.gen(function* () {
      expect(managedProjectGitRefusal(projectId)).toBeNull()
      expect(managedProjectGitRefusal(COACH_PROJECT_ID)).toMatchObject({ message: 'Git is unavailable for Coach.' })
      expect(managedProjectGitRefusal(DIRECTOR_PROJECT_ID)).toMatchObject({
        message: 'Git is unavailable for Director.',
      })
      const checkouts = withoutManagedProjectGit(yield* WorkspaceCheckouts)
      const refused = yield* Effect.flip(checkouts.branches({ projectId: SCRATCH_PROJECT_ID } as never))
      expect(refused).toMatchObject({ code: 'not-a-repository', message: 'Git is unavailable for No project.' })
      expect(yield* checkouts.branches({ projectId } as never)).toEqual(['main'])
    }).pipe(Effect.provide(Layer.mock(WorkspaceCheckouts)({ branches: () => Effect.succeed(['main'] as never) }))),
  )
})

describe('registered checkouts', () => {
  const host = (getProject: WorkspaceStore['Service']['getProject']) =>
    Layer.effect(
      WorkspaceHost,
      Effect.gen(function* () {
        return WorkspaceHost.of({
          store: yield* WorkspaceStore,
          ensureOpen: Effect.void,
          withExecution: () => Effect.die('unused'),
          eventHighWatermark: yield* SubscriptionRef.make(0),
          chatActivity: yield* SubscriptionRef.make(0),
          finishedRuns: yield* SubscriptionRef.make(0),
          deadOutboxEntries: yield* SubscriptionRef.make(0),
          status: yield* SubscriptionRef.make<WorkspaceHostStatus>({ state: 'ready', ownerEpoch: 1 }),
        })
      }),
    ).pipe(
      Layer.provide(Layer.mock(WorkspaceStore)({ getProject })),
      // ensureOpen is typed against the process spawner; this fake never spawns.
      Layer.merge(Layer.mock(ChildProcessSpawner)({})),
    )

  it.effect('resolves the main checkout and marks plain folders', () =>
    Effect.gen(function* () {
      expect(yield* resolveRegisteredCheckout({ projectId })).toEqual({ path: '/repo', directory: false })
    }).pipe(Effect.provide(host(() => Effect.succeed(detail({ path: '/repo' }))))),
  )

  it.effect('a directory checkout is a plain folder', () =>
    Effect.gen(function* () {
      expect(yield* resolveRegisteredCheckout({ projectId })).toEqual({ path: '/folder', directory: true })
    }).pipe(Effect.provide(host(() => Effect.succeed(detail({ path: '/folder', kind: 'directory' }))))),
  )

  it.effect('maps archived and missing Projects to not-found, storage failures to unavailable', () =>
    Effect.gen(function* () {
      const archived = yield* Effect.flip(
        resolveRegisteredCheckout({ projectId }).pipe(
          Effect.provide(host(() => Effect.succeed(detail({ path: '/repo', archivedAt: '2026-01-01T00:00:00.000Z' })))),
        ),
      )
      const missing = yield* Effect.flip(
        resolveRegisteredCheckout({ projectId }).pipe(Effect.provide(host(() => Effect.fail(notFound)))),
      )
      const down = yield* Effect.flip(
        resolveRegisteredCheckout({ projectId }).pipe(
          Effect.provide(
            host(() => Effect.fail(new WorkspaceStoreError({ code: 'database-unavailable', message: 'Down.' }))),
          ),
        ),
      )
      expect([archived, missing, down]).toEqual(['not-found', 'not-found', 'unavailable'])
    }),
  )

  it.effect('never resolves a Git path for No project', () =>
    Effect.gen(function* () {
      expect(yield* Effect.flip(resolveGitCheckoutPath({ projectId: SCRATCH_PROJECT_ID }))).toBe('unavailable')
      expect(yield* resolveGitCheckoutPath({ projectId })).toBe('/repo')
    }).pipe(Effect.provide(host(() => Effect.succeed(detail({ path: '/repo' }))))),
  )
})
