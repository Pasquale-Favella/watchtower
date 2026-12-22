import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as TestClock from 'effect/testing/TestClock'

import { HostCapabilities, HostCapabilitiesLive, type HostCapabilityClient } from '../src/host/host-capabilities.js'

const shell = {} as HostCapabilityClient

const failedUnavailable = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) && JSON.stringify(exit.cause).includes('unavailable')

describe('HostCapabilities (ADR 0060)', () => {
  it.effect('fails at once without a shell when the server expects none', () =>
    Effect.gen(function* () {
      const capabilities = yield* HostCapabilities
      expect(failedUnavailable(yield* Effect.exit(capabilities.client))).toBe(true)
    }).pipe(Effect.provide(HostCapabilitiesLive({ expectHost: false }))),
  )

  it.effect('waits for the shell the server expects, and serves it once attached', () =>
    Effect.gen(function* () {
      const capabilities = yield* HostCapabilities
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
    }).pipe(Effect.provide(HostCapabilitiesLive({ expectHost: true, attachWait: '1 second' }))),
  )

  it.effect('stops waiting for the shell once closed for the shutdown', () =>
    Effect.gen(function* () {
      const capabilities = yield* HostCapabilities
      const waiting = yield* Effect.forkChild(Effect.exit(capabilities.client))
      yield* Effect.yieldNow
      yield* capabilities.close
      expect(failedUnavailable(yield* Fiber.join(waiting))).toBe(true)
      expect(failedUnavailable(yield* Effect.exit(capabilities.client))).toBe(true)
      expect(failedUnavailable(yield* Effect.exit(capabilities.reveal('/tmp/file')))).toBe(true)
    }).pipe(Effect.provide(HostCapabilitiesLive({ expectHost: true, attachWait: '1 minute' }))),
  )
})
