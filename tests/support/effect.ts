import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Queue from 'effect/Queue'
import * as TestClock from 'effect/testing/TestClock'

import { refuseNetwork } from './network-guard.js'

/**
 * The shared harness for Effect tests (docs/agents/effect-services.md).
 *
 * - `it.effect` runs a test on TestClock with a Scope; `it.live` uses the real
 *   clock; `layer(Layer)('name', it => ...)` shares one layer across a block.
 * - `Layer.mock(Service, { ...onlyWhatTheTestUses })` builds a partial fake:
 *   an omitted Effect member dies as unimplemented when the code calls it.
 * - Importing this module refuses outbound network connections for the file
 *   (./network-guard.ts).
 * - `observeSleeps` reports each sleep a fiber registers on TestClock, so a
 *   test waits for background work to park instead of sleeping in real time.
 */
export { assert, describe, expect, it, layer } from '@effect/vitest'

refuseNetwork()

export interface SleepObserver {
  /** Waits until some fiber registers a TestClock sleep of exactly this duration, including one already registered. */
  readonly awaitSleep: (duration: Duration.Input) => Effect.Effect<void>
}

/**
 * Runs `body` with a Clock that records every sleep registered on the test's
 * TestClock. Fibers forked inside `body` (layers, background loops) inherit
 * it. Requires TestClock, which `it.effect` provides.
 */
export const observeSleeps = <A, E, R>(body: (sleeps: SleepObserver) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const testClock = yield* TestClock.testClockWith(Effect.succeed)
    const registered = yield* Queue.unbounded<number>()
    const clock: Clock.Clock = {
      ...testClock,
      sleep: duration =>
        Effect.gen(function* () {
          // startImmediately inserts the deadline before the notification, so
          // a woken observer can adjust the clock past it.
          const sleeper = yield* Effect.forkChild(testClock.sleep(duration), { startImmediately: true })
          yield* Queue.offer(registered, Duration.toMillis(duration))
          return yield* Fiber.join(sleeper)
        }),
    }
    const awaitSleep = Effect.fnUntraced(function* (duration: Duration.Input) {
      const millis = Duration.toMillis(Duration.fromInputUnsafe(duration))
      while ((yield* Queue.take(registered)) !== millis) {
        // A sleep of another duration (a timeout, a retry) belongs to other work.
      }
    })
    return yield* Effect.provideService(body({ awaitSleep }), Clock.Clock, clock)
  })
