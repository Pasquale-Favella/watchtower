import { makeScheduleRunner, type ScheduleActionResult } from '@watchtower/core/application/scheduling/schedule-runner'
import { makeScheduler, SCHEDULER_RECHECK_MS } from '@watchtower/core/application/scheduling/scheduler'
import { directorCheckSchedule } from '@watchtower/core/domain/director/check-schedule'
import { IdGenerator } from '@watchtower/core/ports/id-generator'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { DEFAULT_DIRECTOR_SETTINGS, type DirectorSettings } from '@watchtower/shared/schemas/director'
import type { ScheduleRunId } from '@watchtower/shared/schemas/schedule'
import type { AgentRunId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceOutboxEffect } from '@watchtower/shared/schemas/workspace-outbox'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as TestClock from 'effect/testing/TestClock'

import { IdGeneratorLive } from '../src/platform/id-generator-live.js'
import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

const START = Date.parse('2026-12-30T10:00:00Z')
const MINUTE = 60_000
const learning: DirectorSettings = {
  ...DEFAULT_DIRECTOR_SETTINGS,
  mode: 'learning',
  projectIds: ['p-1' as never],
  agent: { driverId: 'driver-1', connectionId: 'connection-1', modelId: null, modeId: null },
}
const started: ScheduleActionResult = { status: 'started', reason: null, agentRunId: 'run-1' as never }

const harness = Effect.gen(function* () {
  yield* TestClock.setTime(START)
  const context = yield* Layer.build(Layer.merge(WorkspaceStoreLive({ filename: ':memory:' }), IdGeneratorLive))
  const store = Context.get(context, WorkspaceStore)
  const { ownerEpoch } = yield* store.acquireOwnerEpoch('2026-12-30T10:00:00Z')
  let listed = 0
  let delivered = 0
  let broken = false
  const scheduler = yield* makeScheduler({
    store: { ...store, listSchedules: () => Effect.suspend(() => ((listed += 1), store.listSchedules())) },
    ids: Context.get(context, IdGenerator),
    timeZone: () => 'Europe/Rome',
    deliver: Effect.suspend(() => {
      delivered += 1
      return broken ? Effect.fail('The worker is gone.') : Effect.void
    }),
  })
  const save = (settings: DirectorSettings) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      yield* store.saveDirectorSettings({ settings, schedule: directorCheckSchedule(settings, now) })
      yield* scheduler.wake
      yield* settled
    })
  const settled = Effect.yieldNow.pipe(Effect.repeat({ times: 50 }))
  const pass = (minutes: number) => TestClock.adjust(minutes * MINUTE).pipe(Effect.andThen(settled))
  const schedule = Effect.map(store.listSchedules(), ([item]) => item)
  const claim = Effect.flatMap(Clock.currentTimeMillis, now => store.claimOutboxEffects({ ownerEpoch, now, limit: 10 }))
  const owed = Effect.map(claim, ({ entries }) => entries.map(entry => entry.effect))
  const run = (
    effect: WorkspaceOutboxEffect | undefined,
    action: Effect.Effect<ScheduleActionResult, unknown>,
    found: AgentRunId | null = null,
  ) =>
    effect?._tag === 'schedule.run'
      ? makeScheduleRunner(store, {
          'director.check': { findStarted: () => Effect.succeed(found), start: () => action },
          'automation.run': { findStarted: () => Effect.succeed(found), start: () => action },
        })(effect.runId)
      : Effect.die('No start was owed.')
  return {
    store,
    ownerEpoch,
    scheduler,
    save,
    settled,
    pass,
    schedule,
    claim,
    owed,
    run,
    reads: () => listed,
    deliveries: () => delivered,
    breakDelivery: (value: boolean) => (broken = value),
  }
})

describe('schedules', () => {
  it.effect('arms no timer until the setup is complete, and none after it is turned off', () =>
    Effect.gen(function* () {
      const h = yield* harness
      yield* h.save({ ...learning, agent: null })
      expect(yield* h.schedule).toMatchObject({ enabled: false, nextDueAt: null })
      yield* h.save(learning)
      expect(yield* h.schedule).toMatchObject({ enabled: true, nextDueAt: START + 30 * MINUTE })
      yield* h.save({ ...learning, mode: 'off' })
      const reads = h.reads()
      yield* h.pass(600)
      expect(h.reads()).toBe(reads)
      expect(h.deliveries()).toBe(0)
      expect(yield* h.schedule).toMatchObject({ enabled: false, nextDueAt: null, lastRun: null })
    }),
  )

  it.effect('hands each due start to the outbox once and records what came of it', () =>
    Effect.gen(function* () {
      const h = yield* harness
      yield* h.save(learning)
      const reads = h.reads()
      yield* h.pass(29)
      // The recheck reads the clock, not the store.
      expect(h.reads()).toBe(reads)
      yield* h.pass(1)
      expect(h.deliveries()).toBe(1)
      expect(yield* h.schedule).toMatchObject({
        nextDueAt: START + 60 * MINUTE,
        lastRun: { status: 'queued', dueAt: START + 30 * MINUTE },
      })
      const [effect] = yield* h.owed
      yield* h.run(effect, Effect.succeed(started))
      // A crash before the outbox settled makes it run again.
      yield* h.run(effect, Effect.die('A settled start must not act again.'))
      expect((yield* h.schedule)?.lastRun).toMatchObject({ status: 'started', agentRunId: 'run-1' })
    }),
  )

  it.effect('keeps the due time through an unrelated save, and restarts it when the interval changes', () =>
    Effect.gen(function* () {
      const h = yield* harness
      yield* h.save(learning)
      yield* h.pass(20)
      yield* h.save({ ...learning, instructions: 'Never touch the release branch.' })
      expect(yield* h.schedule).toMatchObject({ revision: 1, nextDueAt: START + 30 * MINUTE })
      yield* h.save({ ...learning, checkEveryMinutes: 60 })
      expect(yield* h.schedule).toMatchObject({ revision: 2, nextDueAt: START + 80 * MINUTE })
    }),
  )

  it.effect('does nothing for a start that was waiting when the schedule was paused', () =>
    Effect.gen(function* () {
      const h = yield* harness
      yield* h.save(learning)
      yield* h.pass(30)
      const [effect] = yield* h.owed
      yield* h.save({ ...learning, mode: 'off' })
      yield* h.run(effect, Effect.die('A paused schedule must not act.'))
      expect((yield* h.schedule)?.lastRun).toMatchObject({ status: 'skipped', reason: 'changed' })
    }),
  )

  it.effect('drops a chosen hour that waited while the app was quit', () =>
    Effect.gen(function* () {
      const h = yield* harness
      yield* h.store.saveDirectorSettings({
        settings: learning,
        schedule: {
          ...directorCheckSchedule(learning, START),
          timing: { _tag: 'cron', expression: '30 11 * * *' },
          nextDueAt: START + 30 * MINUTE,
        },
      })
      yield* h.scheduler.wake
      yield* h.pass(30)
      const [effect] = yield* h.owed
      yield* TestClock.setTime(START + 9 * 60 * MINUTE)
      yield* h.run(effect, Effect.die('A chosen hour must not start hours later.'))
      expect((yield* h.schedule)?.lastRun).toMatchObject({ status: 'skipped', reason: 'missed' })
    }),
  )

  it.effect('records an agent that started just before the app quit, even after an edit', () =>
    Effect.gen(function* () {
      const h = yield* harness
      yield* h.save(learning)
      yield* h.pass(30)
      const [effect] = yield* h.owed
      yield* h.save({ ...learning, mode: 'off' })
      yield* h.run(effect, Effect.die('It must not start twice.'), 'run-before-quit' as AgentRunId)
      expect((yield* h.schedule)?.lastRun).toMatchObject({ status: 'started', agentRunId: 'run-before-quit' })
    }),
  )

  it.effect('skips a start while the last one still waits, and recovers from one the outbox gave up', () =>
    Effect.gen(function* () {
      const h = yield* harness
      yield* h.save(learning)
      yield* h.pass(30)
      const [entry] = (yield* h.claim).entries
      if (!entry) return yield* Effect.die('No start was owed.')
      yield* h.pass(30)
      expect((yield* h.schedule)?.lastRun).toMatchObject({ status: 'skipped', reason: 'overlap' })
      yield* h.store.settleOutboxEffect({
        id: entry.id,
        ownerEpoch: h.ownerEpoch,
        outcome: { _tag: 'dead', error: 'handler-failed' },
      })
      yield* h.pass(30)
      expect((yield* h.schedule)?.lastRun).toMatchObject({ status: 'queued', dueAt: START + 90 * MINUTE })
    }),
  )

  it.effect('keeps trying to deliver a start until one works', () =>
    Effect.gen(function* () {
      const h = yield* harness
      yield* h.save(learning)
      h.breakDelivery(true)
      yield* h.pass(30)
      yield* h.pass(1)
      expect(h.deliveries()).toBe(2)
      h.breakDelivery(false)
      yield* h.pass(1)
      yield* h.pass(5)
      expect(h.deliveries()).toBe(3)
      // Nobody took the start, so the next due time asks again.
      yield* h.pass(23)
      expect((yield* h.schedule)?.lastRun).toMatchObject({ reason: 'overlap' })
      expect(h.deliveries()).toBe(4)
    }),
  )

  it.effect('brings the next check back when the clock went back', () =>
    Effect.gen(function* () {
      const h = yield* harness
      yield* h.save(learning)
      yield* TestClock.setTime(START - 600 * MINUTE)
      yield* h.scheduler.wake
      yield* h.settled
      expect((yield* h.schedule)?.nextDueAt).toBe(START - 570 * MINUTE)
    }),
  )

  it.effect('records a failed action and tries again at the next due time', () =>
    Effect.gen(function* () {
      const h = yield* harness
      yield* h.save(learning)
      yield* h.pass(30)
      yield* h.run((yield* h.owed)[0], Effect.fail('no connection'))
      expect((yield* h.schedule)?.lastRun).toMatchObject({ status: 'failed', reason: 'unavailable' })
      yield* h.pass(30)
      expect(h.deliveries()).toBe(2)
    }),
  )

  it.effect('covers the time the computer slept with one start', () =>
    Effect.gen(function* () {
      const h = yield* harness
      yield* h.save(learning)
      yield* TestClock.setTime(START + 8 * 60 * MINUTE + 10 * MINUTE)
      yield* h.settled
      yield* TestClock.adjust(SCHEDULER_RECHECK_MS)
      yield* h.settled
      expect(yield* h.owed).toHaveLength(1)
      expect((yield* h.schedule)?.nextDueAt).toBe(START + 8.5 * 60 * MINUTE)
    }),
  )

  it.effect('claims a due time once, even when two passes race for it', () =>
    Effect.gen(function* () {
      const h = yield* harness
      yield* h.save(learning)
      const schedule = yield* h.schedule
      if (!schedule || schedule.nextDueAt === null) return yield* Effect.die('The schedule is not armed.')
      const claim = (runId: string) =>
        h.store.claimSchedule({
          scheduleId: schedule.id,
          revision: schedule.revision,
          dueAt: schedule.nextDueAt ?? 0,
          runId: runId as ScheduleRunId,
          start: true,
          nextDueAt: START + 60 * MINUTE,
          claimedAt: '2026-12-30T10:30:00.000Z',
        })
      expect(yield* claim('schedule-run-1')).toMatchObject({ status: 'queued' })
      expect(yield* claim('schedule-run-2')).toBeNull()
      expect(yield* h.owed).toHaveLength(1)
    }),
  )
})
