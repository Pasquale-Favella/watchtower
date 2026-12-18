import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Queue from 'effect/Queue'
import * as Scope from 'effect/Scope'
import * as TestClock from 'effect/testing/TestClock'

import {
  type KeyedRunCoordinator,
  makeKeyedRunCoordinator,
} from '../src/application/execution/keyed-run-coordinator.js'

/** A drain that reports each pass on `entered` and parks until the test releases it through `release`. */
const gatedDrain = Effect.gen(function* () {
  const entered = yield* Queue.unbounded<string>()
  const release = yield* Queue.unbounded<string>()
  const passes: string[] = []
  let running = 0
  let maxRunning = 0
  const drain = (key: string) =>
    Effect.gen(function* () {
      running += 1
      maxRunning = Math.max(maxRunning, running)
      passes.push(key)
      yield* Queue.offer(entered, key)
      yield* Queue.take(release)
    }).pipe(Effect.ensuring(Effect.sync(() => (running -= 1))))
  return {
    drain,
    entered,
    passes,
    maxRunning: () => maxRunning,
    releaseOne: Queue.offer(release, 'go'),
  }
})

describe('keyed run coordinator', () => {
  it.effect('runs one drain per key and folds wakes that arrive during a pass into one more pass', () =>
    Effect.gen(function* () {
      const gate = yield* gatedDrain
      const coordinator = yield* makeKeyedRunCoordinator({ drain: gate.drain })

      yield* coordinator.wake('a')
      expect(yield* Queue.take(gate.entered)).toBe('a')
      yield* coordinator.wake('a')
      yield* coordinator.wake('a')
      expect(yield* coordinator.isActive('a')).toBe(true)

      yield* gate.releaseOne
      expect(yield* Queue.take(gate.entered)).toBe('a')
      yield* gate.releaseOne
      yield* coordinator.awaitIdle()

      expect(gate.passes).toEqual(['a', 'a'])
      expect(gate.maxRunning()).toBe(1)
      expect(yield* coordinator.isActive('a')).toBe(false)
    }),
  )

  it.effect('does not lose a wake that lands while the last pass is finishing', () =>
    Effect.gen(function* () {
      const passes: number[] = []
      // The wake lands from inside the pass, after its work: the worst case for a loop that checks then retires.
      const coordinator: KeyedRunCoordinator<string> = yield* makeKeyedRunCoordinator<string, never, never>({
        drain: key =>
          Effect.gen(function* () {
            passes.push(passes.length + 1)
            if (passes.length === 1) yield* coordinator.wake(key)
          }),
      })

      yield* coordinator.run('a')

      expect(passes).toEqual([1, 2])
      expect(yield* coordinator.isActive('a')).toBe(false)
    }),
  )

  it.effect('re-runs on the clock: a wake during a sleeping pass is served after the sleep', () =>
    Effect.gen(function* () {
      let passes = 0
      const coordinator = yield* makeKeyedRunCoordinator({
        drain: () => Effect.sleep('1 second').pipe(Effect.andThen(Effect.sync(() => (passes += 1)))),
      })

      yield* coordinator.wake('a')
      yield* Effect.yieldNow
      yield* coordinator.wake('a')
      yield* TestClock.adjust('1 second')
      yield* Effect.yieldNow
      expect(passes).toBe(1)
      expect(yield* coordinator.isActive('a')).toBe(true)

      yield* TestClock.adjust('1 second')
      yield* coordinator.awaitIdle('a')
      expect(passes).toBe(2)
    }),
  )

  it.effect('drains different keys independently, within the concurrency limit', () =>
    Effect.gen(function* () {
      const gate = yield* gatedDrain
      const coordinator = yield* makeKeyedRunCoordinator({ drain: gate.drain, concurrency: 1 })

      yield* coordinator.wake('a')
      yield* coordinator.wake('b')
      const first = yield* Queue.take(gate.entered)
      yield* Effect.yieldNow
      expect(gate.passes).toEqual([first])
      expect(yield* coordinator.isActive('a')).toBe(true)
      expect(yield* coordinator.isActive('b')).toBe(true)

      yield* gate.releaseOne
      const second = yield* Queue.take(gate.entered)
      expect([first, second].sort()).toEqual(['a', 'b'])
      yield* gate.releaseOne
      yield* coordinator.awaitIdle()
      expect(gate.maxRunning()).toBe(1)
    }),
  )

  it.effect('lets keys drain concurrently when no limit is set', () =>
    Effect.gen(function* () {
      const gate = yield* gatedDrain
      const coordinator = yield* makeKeyedRunCoordinator({ drain: gate.drain })

      yield* coordinator.wake('a')
      yield* coordinator.wake('b')
      const entered = [yield* Queue.take(gate.entered), yield* Queue.take(gate.entered)]
      expect(entered.sort()).toEqual(['a', 'b'])
      expect(gate.maxRunning()).toBe(2)
      yield* gate.releaseOne
      yield* gate.releaseOne
      yield* coordinator.awaitIdle()
    }),
  )

  it.effect('reports started and settled once per busy period, with the last pass exit', () =>
    Effect.gen(function* () {
      const events: string[] = []
      let calls = 0
      const coordinator = yield* makeKeyedRunCoordinator({
        drain: (key: string) =>
          Effect.suspend(() => {
            calls += 1
            return calls === 1 ? Effect.fail('boom' as const) : Effect.void
          }).pipe(Effect.tap(() => Effect.sync(() => events.push(`drain:${key}`)))),
        started: key => Effect.sync(() => events.push(`started:${key}`)),
        settled: (key, exit) => Effect.sync(() => events.push(`settled:${key}:${exit._tag}`)),
      })

      yield* coordinator.run('a')
      yield* coordinator.run('a')

      expect(events).toEqual(['started:a', 'settled:a:Failure', 'started:a', 'drain:a', 'settled:a:Success'])
    }),
  )

  it.effect('keeps serving a wake that arrived before a failing pass ended', () =>
    Effect.gen(function* () {
      let calls = 0
      const coordinator: KeyedRunCoordinator<string> = yield* makeKeyedRunCoordinator<string, string, never>({
        drain: key =>
          Effect.suspend(() => {
            calls += 1
            if (calls > 1) return Effect.void
            return coordinator.wake(key).pipe(Effect.andThen(Effect.fail('boom')))
          }),
      })

      yield* coordinator.run('a')
      expect(calls).toBe(2)
    }),
  )

  it.effect('interrupt cancels the key, drops its pending wake and settles it as interrupted', () =>
    Effect.gen(function* () {
      const gate = yield* gatedDrain
      const settled: Array<Exit.Exit<void, unknown>> = []
      const coordinator = yield* makeKeyedRunCoordinator({
        drain: gate.drain,
        settled: (_key, exit) => Effect.sync(() => settled.push(exit)),
      })

      yield* coordinator.wake('a')
      yield* coordinator.wake('b')
      yield* Queue.take(gate.entered)
      yield* Queue.take(gate.entered)
      yield* coordinator.wake('a')
      yield* coordinator.interrupt('a')

      expect(yield* coordinator.isActive('a')).toBe(false)
      expect(yield* coordinator.isActive('b')).toBe(true)
      expect(settled).toHaveLength(1)
      expect(settled.every(Exit.hasInterrupts)).toBe(true)
      expect(gate.passes.filter(key => key === 'a')).toHaveLength(1)

      yield* coordinator.interrupt('missing')
      yield* coordinator.wake('a')
      expect(yield* Queue.take(gate.entered)).toBe('a')
      yield* gate.releaseOne
      yield* gate.releaseOne
      yield* coordinator.awaitIdle()
    }),
  )

  it.effect('run waits for the pass that covers its wake', () =>
    Effect.gen(function* () {
      const gate = yield* gatedDrain
      const coordinator = yield* makeKeyedRunCoordinator({ drain: gate.drain })

      yield* coordinator.wake('a')
      yield* Queue.take(gate.entered)
      const waiter = yield* Effect.forkChild(coordinator.run('a'), { startImmediately: true })
      yield* gate.releaseOne
      yield* Queue.take(gate.entered)
      expect(waiter.pollUnsafe()).toBeUndefined()
      yield* gate.releaseOne
      yield* Fiber.join(waiter)
      expect(gate.passes).toEqual(['a', 'a'])
    }),
  )

  it.effect('awaitIdle returns at once with no work', () =>
    Effect.gen(function* () {
      const coordinator = yield* makeKeyedRunCoordinator({ drain: () => Effect.void })
      yield* coordinator.awaitIdle()
      yield* coordinator.awaitIdle('a')
      expect(yield* coordinator.isActive('a')).toBe(false)
    }),
  )

  it.effect('belongs to the scope it was made in: closing it interrupts drains and refuses later wakes', () =>
    Effect.gen(function* () {
      const gate = yield* gatedDrain
      const scope = yield* Scope.make()
      const interrupted = yield* Deferred.make<undefined>()
      const coordinator = yield* makeKeyedRunCoordinator({
        drain: (key: string) =>
          gate.drain(key).pipe(Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined))),
      }).pipe(Scope.provide(scope))

      yield* coordinator.wake('a')
      yield* Queue.take(gate.entered)
      yield* Scope.close(scope, Exit.void)
      yield* Deferred.await(interrupted)
      expect(yield* coordinator.isActive('a')).toBe(false)

      yield* coordinator.run('a')
      expect(gate.passes).toEqual(['a'])
      expect(yield* coordinator.isActive('a')).toBe(false)
    }),
  )
})
