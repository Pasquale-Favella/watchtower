import { WorkspaceCheckouts } from '@watchtower/core/ports/workspace-checkouts'
import type { WorkspaceCheckout } from '@watchtower/shared/schemas/workspace'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Queue from 'effect/Queue'
import * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'

import { HarnessSettingsRefresh } from '@/platform/electron/main/harness-settings-refresh.js'
import {
  LifecycleEvents,
  LifecycleRelayLive,
  type LifecycleTopicEvent,
} from '@/platform/electron/main/lifecycle-events.js'
import { RendererRpcFibers } from '@/platform/electron/main/renderer-rpc-fibers.js'
import { LifecycleHub, lifecycleLayer } from '@/platform/electron/main/rpc/lifecycle.js'
import { WorktreeCheckouts } from '@/platform/electron/main/workspace/worktree-checkouts.js'

const harnessesChanged: LifecycleTopicEvent = { _tag: 'HarnessesChanged', rows: [] }
const configChanged: LifecycleTopicEvent = { _tag: 'ConfigChanged' }

/** A hub that records what the relay hands it. */
const recordingHub = (seen: Queue.Queue<string>) =>
  Layer.mock(LifecycleHub)({
    publish: event => Queue.offer(seen, event._tag).pipe(Effect.asVoid),
    workerReplaced: Queue.offer(seen, 'WorkerReplaced').pipe(Effect.asVoid),
  })

describe('LifecycleEvents', () => {
  it.effect('replays events published before the hub subscribes, in order', () =>
    Effect.gen(function* () {
      const topicContext = yield* Layer.build(LifecycleEvents.layer)
      const topic = Context.get(topicContext, LifecycleEvents)
      // Published while the graph builds, before any subscriber exists.
      topic.publishUnsafe(harnessesChanged)
      yield* topic.publish(configChanged)
      topic.publishUnsafe({ _tag: 'WorkerReplaced' })

      const seen = yield* Queue.unbounded<string>()
      yield* Layer.build(
        LifecycleRelayLive.pipe(Layer.provide(Layer.merge(Layer.succeedContext(topicContext), recordingHub(seen)))),
      )
      yield* topic.publish({ _tag: 'LedgerReset' })

      const received = [
        yield* Queue.take(seen),
        yield* Queue.take(seen),
        yield* Queue.take(seen),
        yield* Queue.take(seen),
      ]
      expect(received).toEqual(['HarnessesChanged', 'ConfigChanged', 'WorkerReplaced', 'LedgerReset'])
    }),
  )

  it.effect('feeds the real hub, so a window subscribing later sees rows published before the hub existed', () =>
    Effect.gen(function* () {
      const topicContext = yield* Layer.build(LifecycleEvents.layer)
      Context.get(topicContext, LifecycleEvents).publishUnsafe(harnessesChanged)

      const hubContext = yield* Layer.build(
        lifecycleLayer({
          epoch: 'epoch',
          readSnapshot: {
            scanStatus: () => Effect.succeed({ scanned: false }),
            scanActivity: () => Effect.succeed({ scanning: false, progress: null, error: null }),
            currency: () => Effect.die('unused'),
            updater: () => Effect.die('unused'),
            harnesses: () => Effect.die('unused'),
          },
        }),
      )
      const hub = Context.get(hubContext, LifecycleHub)
      const applied = yield* Deferred.make<undefined>()
      const signalling = Layer.succeed(
        LifecycleHub,
        LifecycleHub.of({
          ...hub,
          publish: event => hub.publish(event).pipe(Effect.andThen(Deferred.succeed(applied, undefined))),
        }),
      )
      yield* Layer.build(
        LifecycleRelayLive.pipe(Layer.provide(Layer.merge(Layer.succeedContext(topicContext), signalling))),
      )
      yield* Deferred.await(applied)

      const frame = yield* Stream.runHead(hub.events('app', ['harnesses'], 'versions'))
      expect(Option.getOrThrow(frame)).toMatchObject({ _tag: 'Snapshot', state: { sequence: 1, harnesses: [] } })
    }),
  )
})

describe('RendererRpcFibers', () => {
  const server = (started: Deferred.Deferred<undefined>, interrupted: Deferred.Deferred<undefined>) =>
    Deferred.succeed(started, undefined).pipe(
      Effect.andThen(Effect.never),
      Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
    )

  it.effect('owns every server fiber and interrupts them all on quit', () =>
    Effect.gen(function* () {
      const fibers = Context.get(yield* Layer.build(RendererRpcFibers.layer), RendererRpcFibers)
      const [startedA, startedB, stoppedA, stoppedB] = yield* Effect.all([
        Deferred.make<undefined>(),
        Deferred.make<undefined>(),
        Deferred.make<undefined>(),
        Deferred.make<undefined>(),
      ])
      yield* fibers.serve(server(startedA, stoppedA))
      yield* fibers.serve(server(startedB, stoppedB))
      yield* Deferred.await(startedA)
      yield* Deferred.await(startedB)
      expect(yield* fibers.size).toBe(2)

      yield* fibers.interruptAll
      yield* Deferred.await(stoppedA)
      yield* Deferred.await(stoppedB)
      expect(yield* fibers.size).toBe(0)
    }),
  )

  it.effect('drops a disconnected window and interrupts the rest when its scope closes', () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      const fibers = Context.get(yield* Layer.buildWithScope(RendererRpcFibers.layer, scope), RendererRpcFibers)
      const [startedA, startedB, stoppedA, stoppedB] = yield* Effect.all([
        Deferred.make<undefined>(),
        Deferred.make<undefined>(),
        Deferred.make<undefined>(),
        Deferred.make<undefined>(),
      ])
      const disconnected = yield* fibers.serve(server(startedA, stoppedA))
      yield* fibers.serve(server(startedB, stoppedB))
      yield* Deferred.await(startedA)
      yield* Deferred.await(startedB)

      yield* Fiber.interrupt(disconnected)
      yield* Deferred.await(stoppedA)
      expect(yield* fibers.size).toBe(1)

      yield* Scope.close(scope, Exit.void)
      yield* Deferred.await(stoppedB)
    }),
  )
})

describe('WorktreeCheckouts', () => {
  const checkout = { id: 'checkout' } as unknown as WorkspaceCheckout
  const request = { projectId: 'project', taskId: 'task' } as unknown as Parameters<
    WorkspaceCheckouts['Service']['createWorktree']
  >[0]

  it.effect('waits until WorkspaceCheckouts is bound, then creates through it', () =>
    Effect.gen(function* () {
      const handle = Context.get(yield* Layer.build(WorktreeCheckouts.layer), WorktreeCheckouts)
      const pending = yield* Effect.forkChild(handle.createWorktree(request), { startImmediately: true })
      const created = yield* Deferred.make<unknown>()
      yield* Layer.build(
        WorktreeCheckouts.bindLive.pipe(
          Layer.provide(
            Layer.merge(
              Layer.succeed(WorktreeCheckouts, handle),
              Layer.mock(WorkspaceCheckouts)({
                createWorktree: received => Deferred.succeed(created, received).pipe(Effect.as(checkout)),
              }),
            ),
          ),
        ),
      )
      expect(yield* Fiber.join(pending)).toBe(checkout)
      expect(yield* Deferred.await(created)).toBe(request)
    }),
  )

  it.effect('a caller interrupted while waiting stops waiting', () =>
    Effect.gen(function* () {
      const handle = Context.get(yield* Layer.build(WorktreeCheckouts.layer), WorktreeCheckouts)
      const pending = yield* Effect.forkChild(handle.createWorktree(request), { startImmediately: true })
      const exit = yield* Fiber.interrupt(pending).pipe(Effect.andThen(Fiber.await(pending)))
      expect(Exit.hasInterrupts(exit)).toBe(true)
    }),
  )
})

describe('HarnessSettingsRefresh', () => {
  it.effect('holds the installed refresh for the installer scope only', () =>
    Effect.gen(function* () {
      const refresh = Context.get(yield* Layer.build(HarnessSettingsRefresh.layer), HarnessSettingsRefresh)
      expect(Option.isNone(yield* refresh.current)).toBe(true)

      const scope = yield* Scope.make()
      const ran = yield* Deferred.make<undefined>()
      yield* refresh.install(Deferred.succeed(ran, undefined).pipe(Effect.asVoid)).pipe(Scope.provide(scope))
      yield* Option.getOrThrow(yield* refresh.current)
      expect(yield* Deferred.isDone(ran)).toBe(true)

      yield* Scope.close(scope, Exit.void)
      expect(Option.isNone(yield* refresh.current)).toBe(true)
    }),
  )
})
