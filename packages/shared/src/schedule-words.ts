import type * as Cron from 'effect/Cron'

import { cronParts, nextCronDate, parseCron } from './cron-expression.js'
import type { ScheduleTiming } from './schemas/schedule.js'

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
/** More clock times than this read better as a rhythm. */
const TIMES_SHOWN_MAX = 4

const two = (value: number) => String(value).padStart(2, '0')
const clock = (hour: number, minute: number) => `${two(hour)}:${two(minute)}`

const listed = (items: ReadonlyArray<string>, last: 'and' | 'or' = 'and') =>
  items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} ${last} ${items.at(-1)}`

/** Runs of three or more neighbours become `first to last`. */
function ranges(values: ReadonlyArray<number>, name: (value: number) => string, last?: 'and' | 'or'): string {
  const items: Array<string> = []
  for (let start = 0; start < values.length;) {
    let end = start
    while (values[end + 1] === (values[end] ?? 0) + 1) end += 1
    const run = values.slice(start, end + 1).map(name)
    if (run.length >= 3) items.push(`${run[0]} to ${run.at(-1)}`)
    else items.push(...run)
    start = end + 1
  }
  return listed(items, last)
}

const isEven = (values: ReadonlyArray<number>, step: number) =>
  values.every((value, index) => value === (values[0] ?? 0) + index * step)

/** The step when the values cover the whole circle evenly from zero, such as 0, 15, 30, 45. */
function evenStep(values: ReadonlyArray<number>, size: number): number | null {
  const step = (values[1] ?? 0) - (values[0] ?? 0)
  return values.length > 1 && values[0] === 0 && step * values.length === size && isEven(values, step) ? step : null
}

const inOrder = (values: ReadonlySet<number>) => [...values].toSorted((left, right) => left - right)

function minutesInWords(minutes: ReadonlyArray<number>): string {
  if (minutes.length === 0 || minutes.length === 60) return 'Every minute'
  const step = evenStep(minutes, 60)
  if (step) return `Every ${step} minutes`
  const [only = 0] = minutes
  if (minutes.length > 1) return `Every hour at minutes ${ranges(minutes, String)}`
  return only === 0 ? 'Every hour' : `Every hour at minute ${only}`
}

function hoursInWords(hours: ReadonlyArray<number>, minutes: ReadonlyArray<number>): string {
  const first = minutes[0] ?? 0
  const last = minutes.at(-1) ?? 59
  const [from = 0] = hours
  const to = hours.at(-1) ?? from
  return hours.length === to - from + 1 && (hours.length > 1 || minutes.length !== 1)
    ? `from ${clock(from, first)} to ${clock(to, last)}`
    : `during the ${hours.length === 1 ? 'hour' : 'hours'} ${ranges(hours, two)}`
}

function timeInWords(minutes: ReadonlyArray<number>, hours: ReadonlyArray<number>): string {
  if (hours.length === 0 || hours.length === 24) return minutesInWords(minutes)
  if (minutes.length > 0 && minutes.length * hours.length <= TIMES_SHOWN_MAX)
    return `At ${listed(hours.flatMap(hour => minutes.map(minute => clock(hour, minute))))}`
  const step = evenStep(hours, 24)
  if (step && minutes.length === 1) return `Every ${step} hours${minutes[0] ? ` at minute ${minutes[0]}` : ''}`
  const gap = (hours[1] ?? 0) - (hours[0] ?? 0)
  const [minute] = minutes
  if (minutes.length === 1 && minute !== undefined && gap > 1 && isEven(hours, gap))
    return `Every ${gap} hours, from ${clock(hours[0] ?? 0, minute)} to ${clock(hours.at(-1) ?? 0, minute)}`
  return `${minutesInWords(minutes)}, ${hoursInWords(hours, minutes)}`
}

function weekdaysInWords(weekdays: ReadonlyArray<number>, last?: 'and' | 'or'): string {
  if (weekdays.join() === '1,2,3,4,5') return 'Monday to Friday'
  if (weekdays.join() === '0,6') return listed(['Saturday', 'Sunday'], last)
  // A week reads from Monday.
  return ranges(
    weekdays.map(day => (day === 0 ? 7 : day)).toSorted((left, right) => left - right),
    day => WEEKDAYS[day % 7] ?? '',
    last,
  )
}

function daysInWords(cron: Cron.Cron, expression: string): string {
  const days = inOrder(cron.days)
  const weekdays = inOrder(cron.weekdays)
  const [, , dayField = '', , weekdayField = ''] = cronParts(expression)
  const months = inOrder(cron.months)
  const everyDay = days.length === 0 || days.length === 31
  const everyWeekday = weekdays.length === 0 || weekdays.length === 7
  const inMonths = months.length === 0 || months.length === 12 ? '' : ranges(months, month => MONTHS[month - 1] ?? '')
  const dates = `on ${days.length === 1 ? 'day' : 'days'} ${ranges(days, String)} of ${inMonths || 'the month'}`
  const onWeekdays = `${weekdaysInWords(weekdays)}${inMonths && ` in ${inMonths}`}`
  // Cron starts when either field matches, unless one of them begins with a star.
  const needsBoth = dayField.startsWith('*') || weekdayField.startsWith('*')
  if (needsBoth ? everyDay && everyWeekday : everyDay || everyWeekday) return inMonths && `every day in ${inMonths}`
  if (everyDay) return onWeekdays
  if (everyWeekday) return dates
  return needsBoth ? `${dates}, only if ${weekdaysInWords(weekdays, 'or')}` : `${dates}, and also ${onWeekdays}`
}

/** Written from what the parser understood, so the words always say when it really starts. */
export function cronInWords(expression: string): string | null {
  const cron = parseCron(expression)
  if (!cron) return null
  const time = timeInWords(inOrder(cron.minutes), inOrder(cron.hours))
  const days = daysInWords(cron, expression)
  if (days) return `${time}, ${days}`
  return time.startsWith('At ') ? `${time}, every day` : time
}

function intervalInWords(minutes: number): string {
  if (minutes % (24 * 60) === 0) return minutes === 24 * 60 ? 'Every 24 hours' : `Every ${minutes / (24 * 60)} days`
  if (minutes % 60 === 0) return minutes === 60 ? 'Every hour' : `Every ${minutes / 60} hours`
  return minutes === 1 ? 'Every minute' : `Every ${minutes} minutes`
}

export const dateInWords = (at: number, timeZone?: string) =>
  new Date(at).toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    year: 'numeric',
    hourCycle: 'h23',
    ...(timeZone ? { timeZone } : {}),
  })

export function timingInWords(timing: ScheduleTiming, timeZone?: string): string {
  switch (timing._tag) {
    case 'interval':
      return intervalInWords(timing.minutes)
    case 'once':
      return `Once, ${dateInWords(timing.at, timeZone)}`
    case 'cron':
      return cronInWords(timing.expression) ?? timing.expression
  }
}

/** The next starts of a schedule counted from `now`. */
export function upcomingTimes(
  timing: ScheduleTiming,
  clock: { readonly now: number; readonly timeZone: string },
  count: number,
): ReadonlyArray<number> {
  switch (timing._tag) {
    case 'interval':
      return Array.from({ length: count }, (_, index) => clock.now + (index + 1) * timing.minutes * 60_000)
    case 'once':
      return timing.at > clock.now ? [timing.at] : []
    case 'cron': {
      const cron = parseCron(timing.expression, clock.timeZone)
      const times: Array<number> = []
      let after = new Date(clock.now)
      while (cron && times.length < count) {
        const next = nextCronDate(cron, after)
        if (!next) break
        times.push(next.getTime())
        after = next
      }
      return times
    }
  }
}

export interface DailyTime {
  readonly hour: number
  readonly minute: number
  /** Sunday is 0. */
  readonly weekdays: ReadonlyArray<number>
}

/** A daily time is stored as cron, so there is one rule for fixed times. */
export function dailyCron({ hour, minute, weekdays }: DailyTime): string {
  const days = weekdays.toSorted((left, right) => left - right)
  const [first = 0] = days
  const inARow = days.length >= 3 && isEven(days, 1)
  return `${minute} ${hour} * * ${days.length === 7 ? '*' : inARow ? `${first}-${days.at(-1)}` : days.join(',')}`
}

/** Null for an expression a time and a set of weekdays cannot show. */
export function readDailyCron(expression: string): DailyTime | null {
  const cron = parseCron(expression)
  if (!cron) return null
  const [minute] = cron.minutes
  const [hour] = cron.hours
  const plain = cronParts(expression).slice(2, 4).join(' ') === '* *'
  if (!plain || minute === undefined || hour === undefined || cron.minutes.size !== 1 || cron.hours.size !== 1)
    return null
  return { hour, minute, weekdays: cron.weekdays.size === 0 ? [0, 1, 2, 3, 4, 5, 6] : inOrder(cron.weekdays) }
}
