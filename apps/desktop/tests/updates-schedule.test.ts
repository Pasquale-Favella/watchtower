import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import type { UpdateStatus } from '@watchtower/shared/schemas/updates'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Logger from 'effect/Logger'
import * as References from 'effect/References'
import * as TestClock from 'effect/testing/TestClock'
import { describe, expect, it, vi } from 'vitest'
import { harnessSettingsMemoryLayer } from 'watchtower-server/harness-settings-store'

import {
  AppUpdates,
  AUTOMATIC_CHECK_INTERVAL,
  AUTOMATIC_CHECK_STARTUP_DELAY,
  AutomaticUpdateChecks,
  type UpdateCheckResult,
  type UpdateDriver,
  UpdateError,
  updatesLayer,
} from '../src/platform/electron/main/updates.js'

type CheckOutcome = UpdateCheckResult | 'fail' | 'defect'
const PRIVATE_DEFECT = 'C:\\private\\update-cache'

const AUTOMATIC_OFF = JSON.stringify({ version: 1, automaticUpdateChecks: false, harnesses: {} })

const NEW_RELEASE: UpdateCheckResult = {
  version: '0.3.0',
  available: true,
  releaseName: 'Watchtower 0.3.0',
  releaseNotes: '- Faster scans',
  releaseDate: '2026-11-20T10:00:00.000Z',
}

/** Runs a program with the updater built on a TestClock, a scripted driver and an in-memory settings store. */
function harness(outcomes: CheckOutcome[], initial?: string) {
  const checks = vi.fn()
  const changed: UpdateStatus[] = []
  const download = vi.fn()
  const driver: UpdateDriver = {
    check: Effect.suspend(() => {
      const outcome = outcomes[Math.min(checks.mock.calls.length, outcomes.length - 1)] ?? 'fail'
      checks()
      if (outcome === 'defect') return Effect.die(new Error(PRIVATE_DEFECT))
      return outcome === 'fail' ? Effect.fail(new UpdateError({ code: 'check-failed' })) : Effect.succeed(outcome)
    }),
    download: Effect.sync(download),
    install: vi.fn(),
    subscribeProgress: () => () => undefined,
  }
  const layer = updatesLayer({
    currentVersion: '0.2.6',
    source: Effect.succeed({ driver, unavailableReason: null }),
    onChange: status => changed.push(status),
    requestInstall: vi.fn(),
  }).pipe(
    Layer.provideMerge(
      Layer.merge(
        NodeFileSystem.layer,
        AutomaticUpdateChecks.fromHarnessSettings.pipe(Layer.provideMerge(harnessSettingsMemoryLayer(initial))),
      ),
    ),
  )
  const run = <A>(program: Effect.Effect<A, never, AppUpdates | HarnessSettingsStore>, logging = Layer.empty) =>
    Effect.runPromise(program.pipe(Effect.provide(layer), Effect.provide(TestClock.layer()), Effect.provide(logging)))
  return { run, checks, changed, download }
}

const setAutomatic = (enabled: boolean) =>
  Effect.flatMap(HarnessSettingsStore, store =>
    store.apply({ _tag: 'set-automatic-update-checks', enabled }).pipe(Effect.orDie),
  )

/** Lets forked fibers (the settings stream, the schedule) reach their next suspension. */
const settle = Effect.repeat(Effect.yieldNow, { times: 20 })
const advance = (duration: Duration.Input) => TestClock.adjust(duration).pipe(Effect.andThen(settle))

describe('automatic update checks', () => {
  it('checks shortly after launch and every four hours, never downloading', async () => {
    const f = harness([{ ...NEW_RELEASE, available: false }])
    await f.run(
      Effect.gen(function* () {
        yield* settle
        expect(f.checks).not.toHaveBeenCalled()
        yield* advance(Duration.subtract(AUTOMATIC_CHECK_STARTUP_DELAY, Duration.millis(1)))
        expect(f.checks).not.toHaveBeenCalled()
        yield* advance(1)
        expect(f.checks).toHaveBeenCalledTimes(1)
        yield* advance(Duration.subtract(AUTOMATIC_CHECK_INTERVAL, Duration.millis(1)))
        expect(f.checks).toHaveBeenCalledTimes(1)
        yield* advance(1)
        expect(f.checks).toHaveBeenCalledTimes(2)
        yield* advance(AUTOMATIC_CHECK_INTERVAL)
        expect(f.checks).toHaveBeenCalledTimes(3)
      }),
    )
    expect(f.download).not.toHaveBeenCalled()
  })

  it('does not check at all when the stored setting is off', async () => {
    const f = harness([NEW_RELEASE], AUTOMATIC_OFF)
    await f.run(
      Effect.gen(function* () {
        yield* settle
        yield* advance(Duration.hours(9))
        expect(f.checks).not.toHaveBeenCalled()
      }),
    )
  })

  it('stops when switched off and restarts, from a fresh launch delay, when switched on', async () => {
    const f = harness([{ ...NEW_RELEASE, available: false }])
    await f.run(
      Effect.gen(function* () {
        yield* settle
        yield* advance(AUTOMATIC_CHECK_STARTUP_DELAY)
        expect(f.checks).toHaveBeenCalledTimes(1)

        yield* setAutomatic(false)
        yield* settle
        yield* advance(Duration.hours(9))
        expect(f.checks).toHaveBeenCalledTimes(1)

        yield* setAutomatic(true)
        yield* settle
        yield* advance(Duration.subtract(AUTOMATIC_CHECK_STARTUP_DELAY, Duration.millis(1)))
        expect(f.checks).toHaveBeenCalledTimes(1)
        yield* advance(1)
        expect(f.checks).toHaveBeenCalledTimes(2)
      }),
    )
  })

  it('is not restarted by a settings change that keeps the toggle', async () => {
    const f = harness([{ ...NEW_RELEASE, available: false }])
    await f.run(
      Effect.gen(function* () {
        yield* settle
        yield* advance(Duration.seconds(10))
        const store = yield* HarnessSettingsStore
        yield* store.apply({ _tag: 'set-automatic-update-checks', enabled: true }).pipe(Effect.orDie)
        yield* settle
        yield* advance(Duration.seconds(5))
        expect(f.checks).toHaveBeenCalledTimes(1)
      }),
    )
  })

  it('checks quietly in ready, keeps the same download, and reports a newer release at the next tick', async () => {
    const f = harness([NEW_RELEASE, NEW_RELEASE, { ...NEW_RELEASE, version: '0.4.0' }])
    const status = await f.run(
      Effect.gen(function* () {
        const updates = yield* AppUpdates
        yield* updates.check
        yield* updates.download
        expect(f.checks).toHaveBeenCalledTimes(1)
        f.changed.length = 0
        yield* settle
        yield* advance(AUTOMATIC_CHECK_STARTUP_DELAY)
        expect(yield* updates.status).toMatchObject({ phase: 'ready', latestVersion: '0.3.0', progress: 100 })
        expect(f.changed.map(status => status.phase)).toEqual(['ready'])
        yield* advance(AUTOMATIC_CHECK_INTERVAL)
        return yield* updates.status
      }),
    )
    expect(f.checks).toHaveBeenCalledTimes(3)
    expect(f.download).toHaveBeenCalledTimes(1)
    expect(f.changed.map(status => status.phase)).toEqual(['ready', 'available'])
    expect(status).toMatchObject({ phase: 'available', latestVersion: '0.4.0', updateAvailable: true, progress: null })
  })

  it('logs only a fixed code for an automatic check defect and retries on the next tick', async () => {
    const f = harness(['defect', NEW_RELEASE])
    const entries: unknown[] = []
    const logging = Logger.layer([
      Logger.make(options => {
        entries.push({ message: options.message, annotations: options.fiber.getRef(References.CurrentLogAnnotations) })
      }),
    ])
    await f.run(
      Effect.gen(function* () {
        yield* settle
        yield* advance(AUTOMATIC_CHECK_STARTUP_DELAY)
        yield* advance(AUTOMATIC_CHECK_INTERVAL)
      }),
      logging,
    )
    expect(f.checks).toHaveBeenCalledTimes(2)
    expect(entries).toContainEqual({
      message: ['update.automatic-check.defect'],
      annotations: { event: 'update.automatic-check.defect', context: 'main', code: 'unexpected-check-failure' },
    })
    expect(JSON.stringify(entries)).not.toContain('update-cache')
  })
})

describe('release info and downloaded updates', () => {
  it('publishes release metadata and checkedAt on a completed check', async () => {
    // Moving the clock to a calendar date would otherwise replay decades of scheduled checks.
    const f = harness([NEW_RELEASE], AUTOMATIC_OFF)
    const { before, after } = await f.run(
      Effect.gen(function* () {
        const updates = yield* AppUpdates
        const before = yield* updates.status
        yield* TestClock.setTime(Date.parse('2026-11-24T12:00:00.000Z'))
        const after = yield* updates.check
        return { before, after }
      }),
    )
    expect(before).toMatchObject({ releaseName: null, releaseNotes: null, releaseDate: null, checkedAt: null })
    expect(after).toMatchObject({
      phase: 'available',
      releaseName: 'Watchtower 0.3.0',
      releaseNotes: '- Faster scans',
      releaseDate: '2026-11-20T10:00:00.000Z',
      checkedAt: '2026-11-24T12:00:00.000Z',
    })
    expect(f.changed.at(-1)).toEqual(after)
  })

  it('clears release info when the newest check finds nothing, but still sets checkedAt', async () => {
    const f = harness([NEW_RELEASE, { version: '0.2.6', available: false }])
    const status = await f.run(
      Effect.gen(function* () {
        const updates = yield* AppUpdates
        yield* updates.check
        return yield* updates.check
      }),
    )
    expect(status).toMatchObject({
      phase: 'current',
      releaseName: null,
      releaseNotes: null,
      checkedAt: expect.any(String),
    })
  })

  it('sets checkedAt and drops stale release info on a failed manual check', async () => {
    const f = harness([NEW_RELEASE, 'fail'])
    const status = await f.run(
      Effect.gen(function* () {
        const updates = yield* AppUpdates
        yield* updates.check
        return yield* updates.check
      }),
    )
    expect(status).toMatchObject({ phase: 'error', releaseNotes: null, checkedAt: expect.any(String) })
  })

  it.each([
    ['fails', 'fail' as const],
    ['finds nothing', { version: '0.2.6', available: false }],
    ['finds the same release', NEW_RELEASE],
  ])('keeps a downloaded update, with its notes, when a later check %s', async (_name, later) => {
    const f = harness([NEW_RELEASE, later], AUTOMATIC_OFF)
    const { ready, afterCheck, installed } = await f.run(
      Effect.gen(function* () {
        const updates = yield* AppUpdates
        yield* updates.check
        const ready = yield* updates.download
        yield* TestClock.adjust(Duration.minutes(5))
        const afterCheck = yield* updates.check
        const installed = yield* updates.install
        return { ready, afterCheck, installed }
      }),
    )
    expect(afterCheck).toMatchObject({
      phase: 'ready',
      latestVersion: '0.3.0',
      updateAvailable: true,
      progress: 100,
      message: null,
      releaseName: 'Watchtower 0.3.0',
      releaseNotes: '- Faster scans',
    })
    expect(afterCheck.checkedAt).not.toBeNull()
    expect(afterCheck.checkedAt).not.toBe(ready.checkedAt)
    expect(installed.phase).toBe('installing')
    expect(f.checks).toHaveBeenCalledTimes(2)
  })

  it('never reports a checking phase while a downloaded update is rechecked', async () => {
    const f = harness([NEW_RELEASE, NEW_RELEASE])
    await f.run(
      Effect.gen(function* () {
        const updates = yield* AppUpdates
        yield* updates.check
        yield* updates.download
        f.changed.length = 0
        yield* updates.check
      }),
    )
    expect(f.changed.map(status => status.phase)).toEqual(['ready'])
  })

  it('install still requires the ready phase', async () => {
    const f = harness([NEW_RELEASE])
    const status = await f.run(
      Effect.gen(function* () {
        const updates = yield* AppUpdates
        yield* updates.check
        return yield* updates.install
      }),
    )
    expect(status.phase).toBe('available')
  })
})
