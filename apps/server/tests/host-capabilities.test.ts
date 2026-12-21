import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as TestClock from 'effect/testing/TestClock'

import { type HostCapabilityClient, HostCapabilities } from '../src/host/host-capabilities.js'

const shell = {} as HostCapabilityClient

const failedUnavailable = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) && JSON.stringify(exit.cause).includes('unavailable')

describe('HostCapabilities (ADR 0060)', () => {
  it.effect('fails at once without a shell when the server expects none', () =>
    Effect.gen(function* () {
      const capabilities = HostCapabilities.make({ expectHost: false })
      expect(failedUnavailable(yield* Effect.exit(capabilities.client))).toBe(true)
    }),
  )

  it.effect('waits for the shell the server expects, and serves it once attached', () =>
    Effect.gen(function* () {
      const capabilities = HostCapabilities.make({ expectHost: true, attachWaitMs: 1000 })
      const waiting = yield* Effect.forkChild(capabilities.client)
      yield* Effect.yieldNow
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* capabilities.attach(shell)
          expect(yield* Fiber.join(waiting)).toBe(shell)
        }),
      )
      // Detached again: a new call waits, then gives up.
      const later = yield* Effect.forkChild(Effect.exit(capabilities.client))
      yield* TestClock.adjust(1000)
      expect(failedUnavailable(yield* Fiber.join(later))).toBe(true)
    }),
  )

  it.effect('stops waiting for the shell once closed for the shutdown', () =>
    Effect.gen(function* () {
      const capabilities = HostCapabilities.make({ expectHost: true, attachWaitMs: 60_000 })
      const waiting = yield* Effect.forkChild(Effect.exit(capabilities.client))
      yield* Effect.yieldNow
      yield* capabilities.close
      expect(failedUnavailable(yield* Fiber.join(waiting))).toBe(true)
      expect(failedUnavailable(yield* Effect.exit(capabilities.client))).toBe(true)
      expect(failedUnavailable(yield* Effect.exit(capabilities.reveal('/tmp/file')))).toBe(true)
    }),
  )
})
