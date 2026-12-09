import * as Cause from 'effect/Cause'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import { tmpdir } from 'os'
import { join } from 'path'

import { makeYieldPoint, readDirectoryOrEmpty, scanIo } from '../src/infrastructure/ingestion/scan-io.js'
import { describe, expect, it } from './support/effect.js'

const isInterrupted = (exit: Exit.Exit<unknown, unknown>): boolean =>
  Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)

describe('scan native IO ownership', () => {
  it.effect('interrupting a scan blocked in native IO waits for the pending leaf to settle', () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<undefined>()
      let release!: () => void
      const pending = new Promise<void>(resolve => {
        release = resolve
      })
      let settled = false
      const scan = yield* Effect.forkChild(
        scanIo(async () => {
          Deferred.doneUnsafe(started, Exit.succeed(undefined))
          await pending
          settled = true
          return 'late value'
        }),
      )
      yield* Deferred.await(started)

      const interruption = yield* Effect.forkChild(Fiber.interrupt(scan), { startImmediately: true })
      yield* Effect.yieldNow
      expect(scan.pollUnsafe()).toBeUndefined()
      expect(settled).toBe(false)

      release()
      yield* Fiber.join(interruption)
      expect(settled).toBe(true)
      expect(isInterrupted(yield* Fiber.await(scan))).toBe(true)
    }),
  )

  it.effect('interrupting a scan blocked in abortable native IO aborts the request signal', () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<AbortSignal>()
      const scan = yield* Effect.forkChild(
        Effect.tryPromise({
          try: signal =>
            new Promise<never>((_resolve, reject) => {
              Deferred.doneUnsafe(started, Exit.succeed(signal))
              signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
            }),
          catch: cause => cause,
        }),
      )
      const signal = yield* Deferred.await(started)

      yield* Fiber.interrupt(scan)
      expect(signal.aborted).toBe(true)
      expect(isInterrupted(yield* Fiber.await(scan))).toBe(true)
    }),
  )

  it.effect('interrupting a scan in a long CPU loop stops it at a yield point', () =>
    Effect.gen(function* () {
      const iterations = 1_000_000
      const running = yield* Deferred.make<undefined>()
      let done = 0
      const scan = yield* Effect.forkChild(
        Effect.gen(function* () {
          const yieldPoint = makeYieldPoint()
          for (let i = 0; i < iterations; i++) {
            yield* yieldPoint
            done++
            if (done === 1) Deferred.doneUnsafe(running, Exit.succeed(undefined))
          }
        }),
      )
      yield* Deferred.await(running)

      yield* Fiber.interrupt(scan)
      expect(isInterrupted(yield* Fiber.await(scan))).toBe(true)
      expect(done).toBeGreaterThan(0)
      expect(done).toBeLessThan(iterations)
    }),
  )

  it.effect('retains native success and error identity', () =>
    Effect.gen(function* () {
      expect(yield* scanIo(async () => 42)).toBe(42)
      const failure = new Error('native failure')
      const error = yield* Effect.flip(
        scanIo(async () => {
          throw failure
        }),
      )
      expect(error).toBe(failure)
    }),
  )

  it.effect('uses an empty directory fallback for read errors', () =>
    Effect.gen(function* () {
      const missingPath = join(tmpdir(), `watchtower-scan-io-missing-${process.pid}`)
      expect(yield* readDirectoryOrEmpty(missingPath)).toEqual([])
    }),
  )
})
