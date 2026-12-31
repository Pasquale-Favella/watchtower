import { NodeServices } from '@effect/platform-node'
import type { Machine } from '@watchtower/shared/schemas/machines'
import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import * as TestClock from 'effect/testing/TestClock'

import { Machines } from '../src/machines/machines.js'
import { ChatNotificationsLive } from '../src/notifications/chat-notifications.js'
import { PushNotifications } from '../src/notifications/push-notifications.js'
import { WorkspaceHost } from '../src/workspace/host.js'

const project = { id: 'project-1', name: 'shop', isCoach: false, isScratch: false, archivedAt: null }
const task = (pendingRequestId: string | null) => ({
  id: 'task-1',
  title: 'Fix the login',
  updatedAt: '2026-12-30T10:00:00.000Z',
  runtime: {
    runStatus: 'awaitingInput',
    pendingRequestKind: pendingRequestId === null ? null : 'approval',
    pendingRequestId,
    latestRun: null,
  },
})

/** Streams hand over in several turns, so the clock moves in small steps. */
const pass = (seconds: number) => Effect.repeat(TestClock.adjust('250 millis'), { times: seconds * 4 })

describe('news of the chats on this machine', () => {
  it.effect('is read only while a browser wants it, also after the store failed to open', () =>
    Effect.gen(function* () {
      const sent: string[] = []
      let reads = 0
      let opens = 0
      let pending: string | null = null
      const wanted = yield* SubscriptionRef.make(false)
      const watermark = yield* SubscriptionRef.make(0)
      const host = {
        ensureOpen: Effect.suspend(() => {
          opens += 1
          return opens === 1
            ? Effect.fail(new WorkspaceStoreError({ code: 'database-unavailable', message: 'Busy' }))
            : Effect.void
        }),
        eventHighWatermark: watermark,
        store: {
          listProjects: () => Effect.succeed({ items: [project], nextAfterId: null }),
          listTasks: () =>
            Effect.sync(() => {
              reads += 1
              return { items: [task(pending)], nextAfterId: null }
            }),
        },
      } as unknown as WorkspaceHost['Service']
      yield* Layer.build(ChatNotificationsLive).pipe(
        Effect.provideService(WorkspaceHost, host),
        Effect.provideService(Machines, {
          changes: Stream.concat(Stream.make<ReadonlyArray<readonly Machine[]>>([]), Stream.never),
        } as unknown as Machines['Service']),
        Effect.provideService(PushNotifications, {
          wanted: SubscriptionRef.changes(wanted),
          send: (message: { readonly body: string }) => Effect.sync(() => sent.push(message.body)),
        } as unknown as PushNotifications['Service']),
      )
      yield* pass(60)
      expect(opens).toBe(0)

      yield* SubscriptionRef.set(wanted, true)
      yield* pass(60)
      expect(opens).toBe(2)
      expect(reads).toBe(1)

      for (const request of ['run:1', 'run:2']) {
        pending = request
        yield* SubscriptionRef.update(watermark, value => value + 1)
        yield* pass(3)
      }
      expect(sent).toEqual(['Waiting for you · shop', 'Waiting for you · shop'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
