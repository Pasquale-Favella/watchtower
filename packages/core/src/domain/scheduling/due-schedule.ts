import { nextCronDate, parseCron } from '@watchtower/shared/cron-expression'
import type { ScheduleTiming } from '@watchtower/shared/schemas/schedule'

const MINUTE_MS = 60_000

/** A fixed time reached later than this is skipped: the user chose the hour, not only the work. */
export const FIXED_TIME_GRACE_MS = 10 * MINUTE_MS

/**
 * The first due time after `now`, or null when none is left. An interval counts from `from`: the last due time, or the
 * moment the schedule was saved.
 */
export function nextDueAt(
  timing: ScheduleTiming,
  clock: { readonly from: number; readonly now: number; readonly timeZone: string },
): number | null {
  switch (timing._tag) {
    case 'interval': {
      const step = timing.minutes * MINUTE_MS
      return clock.from + step * Math.max(1, Math.floor((clock.now - clock.from) / step) + 1)
    }
    case 'once':
      return timing.at > clock.now ? timing.at : null
    case 'cron': {
      const cron = parseCron(timing.expression, clock.timeZone)
      return cron ? (nextCronDate(cron, new Date(clock.now))?.getTime() ?? null) : null
    }
  }
}

/** A due time still ahead, after the clock went back or the computer changed time zone. */
export function correctedDueAt(
  timing: ScheduleTiming,
  clock: { readonly dueAt: number; readonly now: number; readonly timeZone: string },
): number {
  switch (timing._tag) {
    case 'interval':
      return Math.min(clock.dueAt, clock.now + timing.minutes * MINUTE_MS)
    case 'once':
      return clock.dueAt
    case 'cron':
      return nextDueAt(timing, { ...clock, from: clock.now }) ?? clock.dueAt
  }
}

/** A start claimed in time can still wait for an app that was quit before it ran. */
export const staleStart = (timing: ScheduleTiming, claimedAt: number, now: number): boolean =>
  timing._tag !== 'interval' && now - claimedAt > FIXED_TIME_GRACE_MS

export interface DuePlan {
  /** False when the time passed while the app was closed or the computer asleep. */
  readonly start: boolean
  readonly nextDueAt: number | null
}

/** However many times were missed, one start covers them. */
export function planDue(
  timing: ScheduleTiming,
  clock: { readonly dueAt: number; readonly now: number; readonly timeZone: string },
): DuePlan {
  // A later time of the same cron can still be inside the grace when `dueAt` is not.
  const reachedAt =
    timing._tag === 'cron'
      ? nextDueAt(timing, { ...clock, from: clock.dueAt, now: clock.now - FIXED_TIME_GRACE_MS - 1 })
      : clock.dueAt
  return {
    start:
      timing._tag === 'interval' ||
      (reachedAt !== null && reachedAt <= clock.now && clock.now - reachedAt <= FIXED_TIME_GRACE_MS),
    nextDueAt: nextDueAt(timing, { from: clock.dueAt, now: clock.now, timeZone: clock.timeZone }),
  }
}
