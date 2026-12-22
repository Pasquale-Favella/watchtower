import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Queue from 'effect/Queue'
import * as TestClock from 'effect/testing/TestClock'

import { refuseNetwork } from './network-guard.js'

/** Importing this module also refuses outbound network connections for the test file. */
export { assert, describe, expect, it, layer } from '@effect/vitest'

refuseNetwork()

export interface SleepObserver {
  /** Also resolves for a sleep already registered. */
  readonly awaitSleep: (duration: Duration.Input) => Effect.Effect<void>
}

/**
 * Records every sleep on the test's TestClock, including those of fibers forked inside `body`.
 * Requires TestClock.
 */
export const observeSleeps = Effect.fn('Effect.observeSleeps')(function* <A, E, R>(
  body: (sleeps: SleepObserver) => Effect.Effect<A, E, R>,
) {
  const testClock = yield* TestClock.testClockWith(Effect.succeed)
  const registered = yield* Queue.unbounded<number>()
  const clock: Clock.Clock = {
    ...testClock,
    sleep: duration =>
      Effect.gen(function* () {
        // startImmediately registers the deadline before the notification, so a woken observer can
        // adjust the clock past it.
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
