import { RpcInstrumentationLive } from '@watchtower/infrastructure/rpc/rpc-instrumentation'
import { OrbChatsRpcGroup } from '@watchtower/shared/rpc/orb-chats'
import type { ChatActivity, OrbSummary } from '@watchtower/shared/schemas/orb-chats'
import type { RecordDriverEventCommand } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import * as TestClock from 'effect/testing/TestClock'

import { orbChatsHandlers } from '../src/rpc/orb-chats-handlers.js'
import { withChatActivitySignal } from '../src/workspace/chat-activity-signal.js'
import { WorkspaceHost, type WorkspaceHostStatus } from '../src/workspace/host.js'

const working: ChatActivity = {
  taskId: 'task' as never,
  conversationId: 'chat' as never,
  projectId: 'project' as never,
  projectName: 'Project',
  title: 'Chat',
  state: 'working',
  since: '2026-12-30T10:00:00Z',
}

const setup = Effect.gen(function* () {
  const chats: { list: ReadonlyArray<ChatActivity>; reads: number } = { list: [working], reads: 0 }
  const status = yield* SubscriptionRef.make<WorkspaceHostStatus>({ state: 'not-started', ownerEpoch: undefined })
  const chatActivity = yield* SubscriptionRef.make(0)
  const host = WorkspaceHost.of({
    ensureOpen: Effect.die('the orb must not open Workspace'),
    withExecution: () => Effect.die('the orb must not start the execution owner'),
    store: {
      listDirectorProposals: () => Effect.succeed([]),
      listChatActivity: () =>
        Effect.sync(() => {
          chats.reads += 1
          return chats.list
        }),
    } as unknown as WorkspaceHost['Service']['store'],
    eventHighWatermark: yield* SubscriptionRef.make(0),
    chatActivity,
    finishedRuns: yield* SubscriptionRef.make(0),
    deadOutboxEntries: yield* SubscriptionRef.make(0),
    status,
  })
  const layer = Layer.merge(
    orbChatsHandlers.pipe(Layer.provide(Layer.succeed(WorkspaceHost, host))),
    RpcInstrumentationLive,
  )
  const client = yield* RpcTest.makeClient(OrbChatsRpcGroup).pipe(Effect.provide(yield* Layer.build(layer)))
  const signal = SubscriptionRef.update(chatActivity, revision => revision + 1)
  return { chats, status, signal, client }
})

/** Each hop of the stream schedules its next timer only after a yield. */
const settle = Effect.repeat(TestClock.adjust('100 millis'), { times: 10 })

describe('orb chats stream', () => {
  it.effect('stays empty until Workspace is open, then follows it, one read for both windows', () =>
    Effect.gen(function* () {
      const { chats, status, signal, client } = yield* setup
      const seen: Array<number> = []
      yield* client['orb-chats:summary']().pipe(
        Stream.runForEach((summary: OrbSummary) => Effect.sync(() => seen.push(summary.working))),
        Effect.forkScoped,
      )
      yield* client['orb-chats:list']().pipe(Stream.runDrain, Effect.forkScoped)
      yield* settle
      expect([seen, chats.reads]).toEqual([[0], 0])

      yield* SubscriptionRef.set(status, { state: 'ready', ownerEpoch: 1 })
      yield* settle
      expect([seen, chats.reads]).toEqual([[0, 1], 1])

      chats.list = []
      for (let write = 0; write < 20; write++) yield* signal
      yield* settle
      expect(seen).toEqual([0, 1, 0])
      expect(chats.reads).toBeLessThanOrEqual(3)
    }),
  )

  it.effect('keeps up with agents that never stop writing', () =>
    Effect.gen(function* () {
      const { chats, status, signal, client } = yield* setup
      const seen: Array<number> = []
      yield* SubscriptionRef.set(status, { state: 'ready', ownerEpoch: 1 })
      yield* client['orb-chats:summary']().pipe(
        Stream.runForEach((summary: OrbSummary) => Effect.sync(() => seen.push(summary.working))),
        Effect.forkScoped,
      )
      yield* settle
      chats.list = []
      yield* Effect.repeat(Effect.andThen(signal, TestClock.adjust('100 millis')), { times: 20 })
      expect(seen).toEqual([1, 0])
    }),
  )
})

describe('chat activity signal', () => {
  it.effect('ignores text and tools, which change no state', () =>
    Effect.gen(function* () {
      let signals = 0
      const store = withChatActivitySignal(
        { recordDriverEvent: () => Effect.void, dismissDirectorProposal: () => Effect.void } as never,
        Effect.sync(() => (signals += 1)),
      )
      const record = (kind: string) =>
        store.recordDriverEvent('run' as never, { event: { kind } } as unknown as RecordDriverEventCommand)
      yield* record('textDelta')
      yield* record('toolStarted')
      expect(signals).toBe(0)
      yield* record('requestPending')
      yield* record('turnCompleted')
      yield* store.dismissDirectorProposal({} as never)
      expect(signals).toBe(3)
    }),
  )
})
