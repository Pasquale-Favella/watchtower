import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Queue from 'effect/Queue'

import { makeKeyedMutex } from '../src/application/execution/keyed-mutex.js'

describe('keyed mutex', () => {
  it.effect('drops each lock once its last holder or waiter leaves', () =>
    Effect.gen(function* () {
      const { withLock, size } = makeKeyedMutex<string>()
      const holder = yield* Effect.forkChild(withLock('a', Effect.never), { startImmediately: true })
      const waiter = yield* Effect.forkChild(withLock('a', Effect.void), { startImmediately: true })
      yield* withLock('b', Effect.void)
      expect(size()).toBe(1)
      yield* Fiber.interrupt(waiter)
      expect(size()).toBe(1)
      yield* Fiber.interrupt(holder)
      expect(size()).toBe(0)
      yield* Effect.all([withLock('c', Effect.void), withLock('c', Effect.void)], { concurrency: 'unbounded' })
      expect(size()).toBe(0)
    }),
  )

  it.effect('serializes holders of one key and lets other keys through', () =>
    Effect.gen(function* () {
      const { withLock } = makeKeyedMutex<string>()
      const order: string[] = []
      const release = yield* Queue.unbounded<string>()
      const first = yield* Effect.forkChild(
        withLock('a', Effect.sync(() => order.push('a1')).pipe(Effect.andThen(Queue.take(release)))),
        { startImmediately: true },
      )
      const second = yield* Effect.forkChild(
        withLock(
          'a',
          Effect.sync(() => order.push('a2')),
        ),
        { startImmediately: true },
      )
      yield* withLock(
        'b',
        Effect.sync(() => order.push('b')),
      )
      expect(order).toEqual(['a1', 'b'])
      yield* Queue.offer(release, 'go')
      yield* Fiber.join(first)
      yield* Fiber.join(second)
      expect(order).toEqual(['a1', 'b', 'a2'])
    }),
  )
})
