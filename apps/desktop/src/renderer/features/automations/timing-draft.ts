import { cronParts, cronProblem } from '@watchtower/shared/cron-expression'
import { dailyCron, type DailyTime, readDailyCron, upcomingTimes } from '@watchtower/shared/schedule-words'
import { SCHEDULE_INTERVAL_MAX_MINUTES, type ScheduleTiming } from '@watchtower/shared/schemas/schedule'

import { clockTime, localDateKey } from '@/renderer/platform/lib/local-time.js'

export type TimingMode = 'interval' | 'daily' | 'once' | 'cron'
export type IntervalUnit = 'minutes' | 'hours' | 'days'

export const UNIT_MINUTES: Readonly<Record<IntervalUnit, number>> = { minutes: 1, hours: 60, days: 24 * 60 }

/** What the form holds. Every mode keeps its own values, so looking at another one changes nothing. */
export interface TimingDraft {
  readonly mode: TimingMode
  readonly every: string
  readonly unit: IntervalUnit
  readonly time: string
  /** Sunday is 0. */
  readonly weekdays: ReadonlyArray<number>
  /** Local `YYYY-MM-DD`. */
  readonly date: string
  readonly onceTime: string
  readonly cron: string
}

const two = (value: number) => String(value).padStart(2, '0')

const dailyDraft = ({ hour, minute, weekdays }: DailyTime) => ({ time: `${two(hour)}:${two(minute)}`, weekdays })

export function newTimingDraft(now: number): TimingDraft {
  const tomorrow = new Date(now)
  tomorrow.setDate(tomorrow.getDate() + 1)
  return {
    mode: 'daily',
    every: '1',
    unit: 'hours',
    time: '09:00',
    weekdays: [1, 2, 3, 4, 5],
    date: localDateKey(tomorrow),
    onceTime: '09:00',
    cron: '0 9 * * 1-5',
  }
}

export function timingDraftOf(timing: ScheduleTiming, now: number): TimingDraft {
  const draft = newTimingDraft(now)
  switch (timing._tag) {
    case 'interval': {
      const { minutes } = timing
      const unit = minutes % UNIT_MINUTES.days === 0 ? 'days' : minutes % UNIT_MINUTES.hours === 0 ? 'hours' : 'minutes'
      return { ...draft, mode: 'interval', every: String(minutes / UNIT_MINUTES[unit]), unit }
    }
    case 'once': {
      const at = new Date(timing.at)
      return { ...draft, mode: 'once', date: localDateKey(at), onceTime: clockTime(at) }
    }
    case 'cron': {
      const daily = readDailyCron(timing.expression)
      if (!daily) return { ...draft, mode: 'cron', cron: timing.expression }
      return { ...draft, mode: 'daily', ...dailyDraft(daily), cron: timing.expression }
    }
  }
}

/** Daily and Cron say the same time where both can. What only one can say stays when the other changes. */
export function editTiming(draft: TimingDraft, change: Partial<TimingDraft>): TimingDraft {
  const next = { ...draft, ...change }
  if (change.cron !== undefined) {
    const daily = readDailyCron(change.cron)
    return daily ? { ...next, ...dailyDraft(daily) } : next
  }
  if ((change.time === undefined && change.weekdays === undefined) || !readDailyCron(draft.cron)) return next
  const written = readTiming({ ...next, mode: 'daily' })
  return written._tag === 'cron' ? { ...next, cron: written.expression } : next
}

const problem = (message: string) => ({ _tag: 'problem' as const, message })

export type ReadTiming = ScheduleTiming | { readonly _tag: 'problem'; readonly message: string }

export function readCron(text: string): ReadTiming {
  const found = cronProblem(text)
  return found ? problem(found.message) : { _tag: 'cron', expression: cronParts(text).join(' ') }
}

export function readTiming(draft: TimingDraft): ReadTiming {
  switch (draft.mode) {
    case 'interval': {
      const minutes = Number(draft.every) * UNIT_MINUTES[draft.unit]
      if (draft.every.trim() === '' || !Number.isInteger(minutes) || minutes < 1)
        return problem('Enter a whole number, 1 or more.')
      if (minutes > SCHEDULE_INTERVAL_MAX_MINUTES) return problem('The longest interval is 7 days. For more, use Cron.')
      return { _tag: 'interval', minutes }
    }
    case 'daily': {
      const [hour, minute] = draft.time.split(':').map(Number)
      if (draft.time === '' || hour === undefined || minute === undefined) return problem('Choose a time.')
      if (draft.weekdays.length === 0) return problem('Choose at least one day.')
      return { _tag: 'cron', expression: dailyCron({ hour, minute, weekdays: draft.weekdays }) }
    }
    case 'once': {
      const at = new Date(`${draft.date}T${draft.onceTime}`).getTime()
      return Number.isNaN(at) ? problem('Choose a date and a time.') : { _tag: 'once', at }
    }
    case 'cron':
      return readCron(draft.cron)
  }
}

/** A single start in the past would never come. */
export const isStartable = (timing: ReadTiming, now: number): boolean =>
  timing._tag !== 'problem' && (timing._tag !== 'once' || timing.at > now)

/** The next starts. An interval keeps its rhythm, so it continues from the start already planned. */
export function nextStarts(timing: ScheduleTiming, now: number, plannedAt: number | null, count = 3) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  if (timing._tag !== 'interval' || plannedAt === null) return upcomingTimes(timing, { now, timeZone }, count)
  const step = timing.minutes * 60_000
  const first = plannedAt + Math.max(0, Math.floor((now - plannedAt) / step) + 1) * step
  return Array.from({ length: count }, (_, index) => first + index * step)
}
