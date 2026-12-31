import { NodeServices } from '@effect/platform-node'
import type { ExecutionService } from '@watchtower/core/application/commands/execution-service'
import { WorkspaceProjects } from '@watchtower/core/application/commands/workspace-projects'
import { WorkspaceRpcGroup } from '@watchtower/shared/rpc/workspace'
import type { AgentRunId, TaskId } from '@watchtower/shared/schemas/workspace'
import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import * as TestClock from 'effect/testing/TestClock'

import { workspaceHandlers } from '../src/rpc/workspace-handlers.js'
import { WorkspaceHost, type WorkspaceHostStatus } from '../src/workspace/host.js'

const taskId = 'coach-task' as TaskId
const runId = 'coach-run' as AgentRunId

/** `stop` makes the store see the Run stopped, as the end of its worker does. */
const coachWorkspace = Effect.gen(function* () {
  let active = true
  const purged: Array<TaskId> = []
  const interrupted = yield* Deferred.make<AgentRunId>()
  const finishedRuns = yield* SubscriptionRef.make(0)
  const deadOutboxEntries = yield* SubscriptionRef.make(2)
  const store = {
    listActiveCoachRuns: () => Effect.sync(() => (active ? [runId] : [])),
    purgeCoachChat: (id: TaskId) =>
      Effect.suspend(() =>
        active
          ? Effect.fail(new WorkspaceStoreError({ code: 'admission-conflict', message: 'busy' }))
          : Effect.sync(() => void purged.push(id)),
      ),
  } as unknown as WorkspaceHost['Service']['store']
  const execution = {
    interrupt: (id: AgentRunId) => Deferred.succeed(interrupted, id).pipe(Effect.asVoid),
  } as unknown as ExecutionService['Service']
  const host = Layer.effect(
    WorkspaceHost,
    Effect.gen(function* () {
      return WorkspaceHost.of({
        store,
        ensureOpen: Effect.void,
        withExecution: use => use(execution, 1, null as never, null as never),
        eventHighWatermark: yield* SubscriptionRef.make(0),
        chatActivity: yield* SubscriptionRef.make(0),
        finishedRuns,
        deadOutboxEntries,
        status: yield* SubscriptionRef.make<WorkspaceHostStatus>({ state: 'ready', ownerEpoch: 1 }),
      })
    }),
  )
  const handlers = workspaceHandlers().pipe(
    Layer.provide(host),
    Layer.provide(
      Layer.succeed(WorkspaceProjects, {
        register: () => Effect.die('unused'),
        initializeGit: () => Effect.die('unused'),
      }),
    ),
    Layer.provide(NodeServices.layer),
  )
  return {
    handlers,
    purged,
    interrupted,
    stop: Effect.sync(() => {
      active = false
    }).pipe(Effect.andThen(SubscriptionRef.update(finishedRuns, count => count + 1))),
    /** The Run stops in the store without moving either Run signal. */
    settleSilently: Effect.sync(() => {
      active = false
    }),
  }
})

describe('workspace:discardCoachChat', () => {
  it.effect('purges as soon as the interrupted Run ends, without polling the store', () =>
    Effect.gen(function* () {
      const workspace = yield* coachWorkspace
      yield* Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(WorkspaceRpcGroup)
        const discard = yield* Effect.forkScoped(client['workspace:discardCoachChat']({ taskId }))
        expect(yield* Deferred.await(workspace.interrupted)).toBe(runId)
        expect(workspace.purged).toEqual([])
        // The clock never moves: only the Run ending wakes the wait.
        yield* workspace.stop
        yield* Fiber.join(discard)
        expect(workspace.purged).toEqual([taskId])
      }).pipe(Effect.provide(workspace.handlers))
    }),
  )

  it.effect('purges on the next re-check when the Run stops without a signal', () =>
    Effect.gen(function* () {
      const workspace = yield* coachWorkspace
      yield* Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(WorkspaceRpcGroup)
        const discard = yield* Effect.forkScoped(client['workspace:discardCoachChat']({ taskId }))
        yield* Deferred.await(workspace.interrupted)
        yield* workspace.settleSilently
        yield* TestClock.adjust('249 millis')
        expect(workspace.purged).toEqual([])
        yield* TestClock.adjust('1 millis')
        yield* Fiber.join(discard)
        expect(workspace.purged).toEqual([taskId])
      }).pipe(Effect.provide(workspace.handlers))
    }),
  )

  it.effect('reports the conversation in use when the Run has not stopped within the budget', () =>
    Effect.gen(function* () {
      const workspace = yield* coachWorkspace
      yield* Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(WorkspaceRpcGroup)
        const discard = yield* Effect.forkScoped(Effect.flip(client['workspace:discardCoachChat']({ taskId })))
        yield* Deferred.await(workspace.interrupted)
        yield* TestClock.adjust('10 seconds')
        expect((yield* Fiber.join(discard)).code).toBe('conversation-in-use')
        expect(workspace.purged).toEqual([])
      }).pipe(Effect.provide(workspace.handlers))
    }),
  )
})

describe('workspace:status', () => {
  it.effect('reports the outbox entries given up since the host started', () =>
    Effect.gen(function* () {
      const workspace = yield* coachWorkspace
      const status = yield* Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(WorkspaceRpcGroup)
        return yield* client['workspace:status']()
      }).pipe(Effect.provide(workspace.handlers))
      expect(status).toMatchObject({ state: 'ready', ownerEpoch: 1, highWatermark: 0, deadOutboxEntries: 2 })
    }),
  )
})
