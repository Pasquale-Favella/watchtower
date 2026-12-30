import * as Cron from 'effect/Cron'
import * as Result from 'effect/Result'

/** Any date in a leap year works: it only tells whether the expression ever matches. */
const PROBE = new Date('2028-01-01T00:00:00Z')

/** Null unless it has the five usual fields and names a date that exists. */
export function parseCron(expression: string, timeZone = 'UTC'): Cron.Cron | null {
  // The parser also accepts a leading seconds field.
  if (expression.trim().split(/\s+/).length !== 5) return null
  const cron = Result.getOrNull(Cron.parse(expression.trim(), timeZone))
  return cron && nextCronDate(cron, PROBE) ? cron : null
}

/** `Cron.next` throws for a date that never comes, such as 31 February. */
export function nextCronDate(cron: Cron.Cron, after: Date): Date | null {
  return Result.getOrNull(Result.try(() => Cron.next(cron, after)))
}
