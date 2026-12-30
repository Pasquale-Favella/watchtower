import type { Schedule, ScheduleRunId } from '@watchtower/shared/schemas/schedule'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as FiberHandle from 'effect/FiberHandle'
import type * as Scope from 'effect/Scope'

import { planDue } from '../../domain/scheduling/due-schedule.js'
import type { IdGenerator } from '../../ports/id-generator.js'
import type { WorkspaceStore } from '../../ports/workspace-store.js'
import { makeKeyedRunCoordinator } from '../execution/keyed-run-coordinator.js'

const SCHEDULER = 'workspace-scheduler'

/** A sleeping computer or a changed clock makes a long timer late, so the clock is read again at least this often. */
export const SCHEDULER_RECHECK_MS = 60_000

export interface SchedulerOptions {
  readonly store: Pick<WorkspaceStore['Service'], 'listSchedules' | 'claimSchedule'>
  readonly ids: IdGenerator['Service']
  readonly timeZone: () => string
  /** Makes sure an outbox dispatcher runs: the claim left it the work. */
  readonly deliver: Effect.Effect<void, unknown>
}

export interface Scheduler {
  /** Reads the schedules again. */
  readonly wake: Effect.Effect<void>
  readonly stop: Effect.Effect<void>
}

/** Turns due schedules into outbox entries and does none of their work itself. No timer runs while none is due. */
export const makeScheduler = Effect.fnUntraced(function* (
  options: SchedulerOptions,
): Effect.fn.Return<Scheduler, never, Scope.Scope> {
  const { store, ids } = options
  const timer = yield* FiberHandle.make<unknown, never>()
  let stopped = false

  // Late-bound: the timer wakes the coordinator built below.
  const wakeRef: { wake: Effect.Effect<void> } = { wake: Effect.void }

  const sleepUntil = (dueAt: number): Effect.Effect<void> =>
    Effect.gen(function* () {
      for (;;) {
        const left = dueAt - (yield* Clock.currentTimeMillis)
        if (left <= 0) return
        yield* Effect.sleep(Math.min(left, SCHEDULER_RECHECK_MS))
      }
    })

  const arm = (dueAt: number | null): Effect.Effect<void> =>
    dueAt === null || stopped
      ? FiberHandle.clear(timer)
      : FiberHandle.run(timer, sleepUntil(dueAt).pipe(Effect.andThen(Effect.suspend(() => wakeRef.wake)))).pipe(
          Effect.asVoid,
        )

  const claim = Effect.fnUntraced(function* (schedule: Schedule, dueAt: number, now: number) {
    const plan = planDue(schedule.timing, { dueAt, now, timeZone: options.timeZone() })
    const run = yield* store.claimSchedule({
      scheduleId: schedule.id,
      revision: schedule.revision,
      dueAt,
      runId: `schedule-run-${yield* ids.randomUuid}` as ScheduleRunId,
      ...plan,
      claimedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
    })
    return run?.status === 'queued'
  })

  const pass = Effect.gen(function* () {
    let queued = false
    for (;;) {
      if (stopped) return
      const now = yield* Clock.currentTimeMillis
      const waiting: Array<number> = []
      let claimed = false
      for (const schedule of yield* store.listSchedules()) {
        if (!schedule.enabled || schedule.nextDueAt === null) continue
        if (schedule.nextDueAt > now) {
          waiting.push(schedule.nextDueAt)
          continue
        }
        claimed = true
        queued = (yield* claim(schedule, schedule.nextDueAt, now)) || queued
      }
      // Read again after a claim: it armed the next due time, or lost to an edit.
      if (claimed) continue
      yield* arm(waiting.length > 0 ? Math.min(...waiting) : null)
      break
    }
    if (queued) yield* options.deliver
  })

  const coordinator = yield* makeKeyedRunCoordinator<string, unknown, never>({
    drain: () =>
      pass.pipe(
        Effect.catchCause(cause => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause)
          return Effect.logWarning('Scheduler pass failed', cause).pipe(
            Effect.andThen(Clock.currentTimeMillis),
            Effect.flatMap(now => arm(now + SCHEDULER_RECHECK_MS)),
          )
        }),
      ),
  })

  const wake = Effect.suspend(() => (stopped ? Effect.void : coordinator.wake(SCHEDULER)))
  wakeRef.wake = wake

  return {
    wake,
    stop: Effect.suspend(() => {
      stopped = true
      return FiberHandle.clear(timer).pipe(Effect.andThen(coordinator.interrupt(SCHEDULER)))
    }),
  }
})
