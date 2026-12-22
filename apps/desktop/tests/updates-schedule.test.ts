import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Logger from 'effect/Logger'
import * as References from 'effect/References'

import {
  AUTOMATIC_CHECK_INTERVAL,
  AUTOMATIC_CHECK_RETRY_DELAY,
  AUTOMATIC_CHECK_STARTUP_DELAY,
} from '../src/platform/electron/main/updates.js'
import { advance, AUTOMATIC_OFF, makeUpdates, NEW_RELEASE, NOTHING_NEW } from './support/app-updates.js'

const justBefore = (duration: Duration.Duration) => advance(Duration.subtract(duration, Duration.millis(1)))
const NEWER_RELEASE = { ...NEW_RELEASE, version: '0.4.0' }

describe('automatic update checks', () => {
  it.effect('checks shortly after launch and then every hour', () =>
    Effect.gen(function* () {
      const f = yield* makeUpdates({ checks: [NOTHING_NEW] })
      yield* justBefore(AUTOMATIC_CHECK_STARTUP_DELAY)
      expect(f.check).not.toHaveBeenCalled()
      yield* advance(1)
      expect(f.check).toHaveBeenCalledTimes(1)
      yield* justBefore(AUTOMATIC_CHECK_INTERVAL)
      expect(f.check).toHaveBeenCalledTimes(1)
      yield* advance(1)
      expect(f.check).toHaveBeenCalledTimes(2)
      yield* advance(AUTOMATIC_CHECK_INTERVAL)
      expect(f.check).toHaveBeenCalledTimes(3)
      expect(f.download).not.toHaveBeenCalled()
    }),
  )

  it.effect('checks again shortly after the machine resumes', () =>
    Effect.gen(function* () {
      const f = yield* makeUpdates({ checks: [NOTHING_NEW] })
      yield* advance(AUTOMATIC_CHECK_STARTUP_DELAY)
      yield* advance('30 minutes')
      yield* f.resume
      yield* justBefore(AUTOMATIC_CHECK_STARTUP_DELAY)
      expect(f.check).toHaveBeenCalledTimes(1)
      yield* advance(1)
      expect(f.check).toHaveBeenCalledTimes(2)
      // The hour starts over: the schedule before the resume no longer runs beside the new one.
      yield* justBefore(AUTOMATIC_CHECK_INTERVAL)
      expect(f.check).toHaveBeenCalledTimes(2)
      yield* advance(1)
      expect(f.check).toHaveBeenCalledTimes(3)
    }),
  )

  it.effect('retries a failed check once, then waits for the next hour', () =>
    Effect.gen(function* () {
      const f = yield* makeUpdates({ checks: ['fail'] })
      yield* advance(AUTOMATIC_CHECK_STARTUP_DELAY)
      expect(f.check).toHaveBeenCalledTimes(1)
      yield* justBefore(AUTOMATIC_CHECK_RETRY_DELAY)
      expect(f.check).toHaveBeenCalledTimes(1)
      yield* advance(1)
      expect(f.check).toHaveBeenCalledTimes(2)
      yield* justBefore(AUTOMATIC_CHECK_INTERVAL)
      expect(f.check).toHaveBeenCalledTimes(2)
      yield* advance(1)
      expect(f.check).toHaveBeenCalledTimes(3)
    }),
  )

  it.effect('does nothing at all when the stored setting is off, not even on resume', () =>
    Effect.gen(function* () {
      const f = yield* makeUpdates({ settings: AUTOMATIC_OFF })
      yield* f.resume
      yield* advance(Duration.hours(9))
      expect(f.check).not.toHaveBeenCalled()
    }),
  )

  it.effect('stops when switched off and restarts, from a fresh launch delay, when switched on', () =>
    Effect.gen(function* () {
      const f = yield* makeUpdates({ checks: ['fail', NOTHING_NEW] })
      yield* advance(AUTOMATIC_CHECK_STARTUP_DELAY)
      expect(f.check).toHaveBeenCalledTimes(1)
      yield* f.setAutomatic(false)
      yield* advance(Duration.hours(9))
      expect(f.check).toHaveBeenCalledTimes(1)
      yield* f.setAutomatic(true)
      yield* justBefore(AUTOMATIC_CHECK_STARTUP_DELAY)
      expect(f.check).toHaveBeenCalledTimes(1)
      yield* advance(1)
      expect(f.check).toHaveBeenCalledTimes(2)
    }),
  )

  it.effect('is not restarted by a settings change that keeps the toggle', () =>
    Effect.gen(function* () {
      const f = yield* makeUpdates({ checks: [NOTHING_NEW] })
      yield* advance(Duration.seconds(10))
      yield* f.setAutomatic(true)
      yield* advance(Duration.seconds(5))
      expect(f.check).toHaveBeenCalledTimes(1)
    }),
  )

  it.effect('logs only a fixed code for a defect and tries again at the next tick', () =>
    Effect.gen(function* () {
      const entries: unknown[] = []
      const logging = Logger.layer([
        Logger.make(options => {
          entries.push({
            message: options.message,
            annotations: options.fiber.getRef(References.CurrentLogAnnotations),
          })
        }),
      ])
      yield* Effect.gen(function* () {
        const f = yield* makeUpdates({ checks: ['defect', NOTHING_NEW] })
        yield* advance(AUTOMATIC_CHECK_STARTUP_DELAY)
        expect((yield* f.updates.status).phase).toBe('error')
        yield* advance(AUTOMATIC_CHECK_INTERVAL)
        expect(f.check).toHaveBeenCalledTimes(2)
      }).pipe(Effect.provide(logging))
      expect(entries).toContainEqual({
        message: ['update.automatic-check.defect'],
        annotations: {
          event: 'update.automatic-check.defect',
          context: 'main',
          code: 'unexpected-check-failure',
        },
      })
      expect(JSON.stringify(entries)).not.toContain('update-cache')
    }),
  )
})

describe('background downloads', () => {
  it.effect('downloads what an automatic check found and never installs it', () =>
    Effect.gen(function* () {
      const f = yield* makeUpdates()
      yield* advance(AUTOMATIC_CHECK_STARTUP_DELAY)
      expect(yield* f.updates.status).toMatchObject({ phase: 'ready', latestVersion: '0.3.0' })
      // The check just before it is recent enough.
      expect(f.check).toHaveBeenCalledTimes(1)
      yield* advance(AUTOMATIC_CHECK_INTERVAL)
      expect(f.check).toHaveBeenCalledTimes(2)
      expect(f.download).toHaveBeenCalledTimes(1)
      expect(f.metered).toHaveBeenCalledTimes(1)
      expect(f.requestInstall).not.toHaveBeenCalled()
    }),
  )

  it.effect('replaces a downloaded update with a newer release', () =>
    Effect.gen(function* () {
      const f = yield* makeUpdates({ checks: [NEW_RELEASE, NEWER_RELEASE] })
      yield* advance(AUTOMATIC_CHECK_STARTUP_DELAY)
      yield* advance(AUTOMATIC_CHECK_INTERVAL)
      expect(yield* f.updates.status).toMatchObject({ phase: 'ready', latestVersion: '0.4.0' })
      expect(f.download).toHaveBeenCalledTimes(2)
    }),
  )

  it.effect('tries each version once per run, and leaves the retry to the user', () =>
    Effect.gen(function* () {
      const f = yield* makeUpdates({ downloads: ['fail', 'ok'] })
      yield* advance(AUTOMATIC_CHECK_STARTUP_DELAY)
      yield* advance(AUTOMATIC_CHECK_INTERVAL)
      expect(f.check).toHaveBeenCalledTimes(2)
      expect(f.download).toHaveBeenCalledTimes(1)
      expect(yield* f.updates.status).toMatchObject({ phase: 'available', message: expect.any(String) })
      expect(yield* f.updates.download).toMatchObject({ phase: 'ready' })
    }),
  )

  it.effect('waits while the network is metered', () =>
    Effect.gen(function* () {
      const f = yield* makeUpdates()
      f.metered.mockReturnValueOnce(true)
      yield* advance(AUTOMATIC_CHECK_STARTUP_DELAY)
      expect(yield* f.updates.status).toMatchObject({ phase: 'available', message: null })
      expect(f.download).not.toHaveBeenCalled()
      yield* advance(AUTOMATIC_CHECK_INTERVAL)
      expect((yield* f.updates.status).phase).toBe('ready')
    }),
  )
})
