import * as net from 'node:net'

import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Ref from 'effect/Ref'
import * as TestClock from 'effect/testing/TestClock'

import { describe, expect, it, layer, observeSleeps } from '../src/effect.js'

const unguardedConnect = net.Socket.prototype.connect

class Counter extends Context.Service<
  Counter,
  {
    readonly increment: Effect.Effect<number>
    readonly reset: Effect.Effect<void>
  }
>()('watchtower/tests/support/Counter') {
  static readonly layerTest = Layer.effect(
    Counter,
    Effect.gen(function* () {
      const count = yield* Ref.make(0)
      return Counter.of({ increment: Ref.updateAndGet(count, n => n + 1), reset: Ref.set(count, 0) })
    }),
  )
}

describe('Effect test harness', () => {
  it.effect('refuses the network for every test of a file that imports it', () =>
    Effect.sync(() => {
      expect(net.Socket.prototype.connect).not.toBe(unguardedConnect)
    }),
  )

  it.effect('waits for a background loop to park on TestClock instead of sleeping', () =>
    observeSleeps(sleeps =>
      Effect.gen(function* () {
        const ticks = yield* Ref.make(0)
        yield* Effect.forkScoped(
          Effect.gen(function* () {
            // A sleep of another duration does not satisfy awaitSleep('4 hours').
            yield* Effect.sleep('1 minute')
            yield* Ref.update(ticks, n => n + 1)
            yield* Effect.sleep('4 hours')
          }).pipe(Effect.forever),
        )
        yield* TestClock.adjust('1 minute')
        yield* sleeps.awaitSleep('4 hours')
        expect(yield* Ref.get(ticks)).toBe(1)
        yield* TestClock.adjust('3 hours')
        expect(yield* Ref.get(ticks)).toBe(1)
        yield* TestClock.adjust('1 hour')
        yield* TestClock.adjust('1 minute')
        yield* sleeps.awaitSleep('4 hours')
        expect(yield* Ref.get(ticks)).toBe(2)
      }),
    ),
  )

  it.effect('builds a partial fake with Layer.mock that dies on an unimplemented member', () =>
    Effect.gen(function* () {
      const fake = Layer.mock(Counter)({ increment: Effect.succeed(41) })
      expect(yield* Effect.flatMap(Counter, counter => counter.increment).pipe(Effect.provide(fake))).toBe(41)
      const reset = yield* Effect.flatMap(Counter, counter => counter.reset).pipe(Effect.provide(fake), Effect.exit)
      expect(Exit.hasDies(reset)).toBe(true)
    }),
  )

  it.effect('interrupts a forked fiber parked on virtual time without waiting for it', () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(Effect.sleep('1 day'))
      yield* Fiber.interrupt(fiber)
      expect(Exit.hasInterrupts(yield* Fiber.await(fiber))).toBe(true)
    }),
  )
})

layer(Counter.layerTest)('a layer shared by a block', it => {
  it.effect('starts from the layer state', () =>
    Effect.gen(function* () {
      expect(yield* (yield* Counter).increment).toBe(1)
    }),
  )

  it.effect('sees the state the previous test left', () =>
    Effect.gen(function* () {
      expect(yield* (yield* Counter).increment).toBe(2)
    }),
  )
})
