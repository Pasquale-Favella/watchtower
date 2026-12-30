import * as Cron from 'effect/Cron'
import * as Result from 'effect/Result'

/** Any date in a leap year works: it only tells whether the expression ever matches. */
const PROBE = new Date('2028-01-01T00:00:00Z')

export const CRON_FIELDS = ['minute', 'hour', 'day', 'month', 'weekday'] as const
export type CronField = (typeof CRON_FIELDS)[number]

export const CRON_LIMITS: Record<CronField, { readonly min: number; readonly max: number }> = {
  minute: { min: 0, max: 59 },
  hour: { min: 0, max: 23 },
  day: { min: 1, max: 31 },
  month: { min: 1, max: 12 },
  weekday: { min: 0, max: 7 },
}
const NAMES: Partial<Record<CronField, ReadonlyArray<string>>> = {
  month: ['', 'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'],
  weekday: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
}
const FIELD_NAMES: Record<CronField, string> = {
  minute: 'Minute',
  hour: 'Hour',
  day: 'Day',
  month: 'Month',
  weekday: 'Weekday',
}
export const CRON_SHORTCUTS: Readonly<Record<string, string>> = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
}

export const cronParts = (expression: string): ReadonlyArray<string> => {
  const trimmed = expression.trim()
  return trimmed === '' ? [] : trimmed.split(/\s+/)
}

/** Null unless it has the five usual fields and names a date that exists. */
export function parseCron(expression: string, timeZone = 'UTC'): Cron.Cron | null {
  const parts = cronParts(expression)
  // The parser also accepts a leading seconds field.
  if (parts.length !== CRON_FIELDS.length) return null
  const cron = Result.getOrNull(Cron.parse(parts.join(' '), timeZone))
  return cron && nextCronDate(cron, PROBE) ? cron : null
}

/** `Cron.next` throws for a date that never comes, such as 31 February. */
export function nextCronDate(cron: Cron.Cron, after: Date): Date | null {
  return Result.getOrNull(Result.try(() => Cron.next(cron, after)))
}

export interface CronProblem {
  /** Null when the whole expression is wrong, not one field. */
  readonly field: CronField | null
  readonly message: string
  /** An expression or field that would work, when there is one obvious choice. */
  readonly suggestion?: string
}

/** `a, b and c`. */
export const listed = (words: ReadonlyArray<string>, last: 'and' | 'or' = 'and') =>
  words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} ${last} ${words.at(-1)}`

const numberIn = (field: CronField, value: string): number | null => {
  if (/^\d+$/.test(value)) return Number(value)
  const index = (NAMES[field] ?? []).indexOf(value.toLowerCase())
  return value !== '' && index >= 0 ? index : null
}

function fieldProblem(field: CronField, value: string): CronProblem | null {
  const { min, max } = CRON_LIMITS[field]
  const name = FIELD_NAMES[field]
  const problem = (message: string, suggestion?: string): CronProblem => ({
    field,
    message,
    ...(suggestion !== undefined ? { suggestion } : {}),
  })
  if (value === '?') return problem(`${name} can't be "?". Use * for any.`, '*')
  if (/^(?:lw?|\d+(?:[lw]|#\d+))$/i.test(value))
    return problem(`${name} can't use L, W or #. Use numbers, * or a range.`)
  for (const item of value.split(',')) {
    if (item === '') return problem(`${name} has an extra comma.`, value.split(',').filter(Boolean).join(',') || '*')
    const [range = '', step, ...more] = item.split('/')
    if (more.length > 0) return problem(`${name} can have only one "/" in "${item}".`)
    if (step !== undefined) {
      if (!/^\d+$/.test(step)) return problem(`${name} needs a number after "/", like */5.`)
      if (Number(step) < 1 || Number(step) > max)
        return problem(`${name} can repeat every 1 to ${max}, not every ${Number(step)}.`)
    }
    if (range === '*') continue
    const ends = range.split('-')
    if (ends.length > 2 || ends.includes(''))
      return problem(`${name} can't be "${item}". Write a range like ${min}-${min + 4}.`)
    const numbers: Array<number> = []
    for (const end of ends) {
      const parsed = numberIn(field, end)
      if (parsed === null)
        return problem(
          `${name} can't be "${end}". Use a number from ${min} to ${max}${NAMES[field] ? `, a name like ${field === 'month' ? 'JAN' : 'MON'}` : ''}, or *.`,
        )
      if (parsed < min || parsed > max) return problem(`${name} must be between ${min} and ${max}.`)
      numbers.push(parsed)
    }
    const [from = min, to = from] = numbers
    if (from > to) {
      const last = field === 'weekday' ? 6 : max
      // Sunday is also 7, so 7-2 means 0-2.
      const fixed = from > last ? `0-${to}` : wrapped(from, to, min, last)
      const every = step === undefined ? '' : `/${step}`
      const split = fixed.replaceAll(',', `${every},`) + every
      const suggestion = step === undefined && value === item ? fixed : undefined
      return problem(`${name} range ${range} goes backwards. Write ${split} instead.`, suggestion)
    }
  }
  return null
}

const wrapped = (from: number, to: number, min: number, max: number) =>
  [
    [from, max],
    [min, to],
  ]
    .map(([start, end]) => (start === end ? String(start) : `${start}-${end}`))
    .join(',')

/** Null when the expression works. The message says what to change, and a suggestion always works. */
export function cronProblem(expression: string): CronProblem | null {
  const problem = findProblem(expression)
  if (problem?.suggestion === undefined || cronProblem(problem.suggestion) === null) return problem
  return { field: problem.field, message: problem.message }
}

function findProblem(expression: string): CronProblem | null {
  const parts = cronParts(expression)
  if (parts.length === 0) return { field: null, message: 'Enter five fields, such as 0 9 * * 1-5.' }
  const [first = ''] = parts
  if (first.startsWith('@')) {
    const suggestion = parts.length === 1 ? CRON_SHORTCUTS[first.toLowerCase()] : undefined
    return {
      field: null,
      message: suggestion
        ? `Write ${first} as five fields.`
        : 'Names that start with @ are not supported. Enter five fields.',
      ...(suggestion ? { suggestion } : {}),
    }
  }
  if (/^(?:CRON_)?TZ=/.test(first))
    return {
      field: null,
      message: `Remove ${first}. Times use this computer's time zone.`,
      suggestion: parts.slice(1).join(' '),
    }
  for (const [index, field] of CRON_FIELDS.entries()) {
    const value = parts[index]
    if (value === undefined) break
    // Six fields shift every position, so the count is the real problem.
    if (parts.length > CRON_FIELDS.length) break
    const problem = fieldProblem(field, value)
    if (problem) {
      const { suggestion, ...rest } = problem
      return parts.length === CRON_FIELDS.length && suggestion !== undefined
        ? { ...rest, suggestion: parts.with(index, suggestion).join(' ') }
        : rest
    }
  }
  if (parts.length < CRON_FIELDS.length) {
    const missing = CRON_FIELDS.slice(parts.length)
    return {
      field: missing[0] ?? null,
      message: `Add ${listed(missing)}. Use * for any.`,
      suggestion: [...parts, ...missing.map(() => '*')].join(' '),
    }
  }
  if (parts.length > CRON_FIELDS.length) {
    const rest = parts.slice(1).join(' ')
    const seconds = parts.length === CRON_FIELDS.length + 1 && cronProblem(rest) === null
    // `0 9 * * 1-5 *` can also end with a year, and dropping the first field would change its meaning.
    const maybeYear = parts.at(-1) === '*' && parts.at(-2) !== '*'
    return {
      field: null,
      message: seconds
        ? `Use five fields: there is no field for seconds${maybeYear ? ' or years' : ''}.`
        : `Use five fields, not ${parts.length}.`,
      ...(seconds && !maybeYear ? { suggestion: rest } : {}),
    }
  }
  return parseCron(expression)
    ? null
    : { field: 'day', message: 'This date never comes: the month is too short for that day.' }
}
