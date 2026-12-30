import * as Cron from 'effect/Cron'
import * as Result from 'effect/Result'
import { describe, expect, it } from 'vitest'

import { cronProblem, parseCron } from '../src/cron-expression.js'
import { cronInWords, dailyCron, readDailyCron, timingInWords, upcomingTimes } from '../src/schedule-words.js'

describe('cron in words', () => {
  it.each([
    ['0 9 * * *', 'At 09:00, every day'],
    ['0 9 * * 1-5', 'At 09:00, Monday to Friday'],
    ['0 9 * * MON-FRI', 'At 09:00, Monday to Friday'],
    ['0 9,17 * * 0,6', 'At 09:00 and 17:00, Saturday and Sunday'],
    ['0 9 * * 5-7', 'At 09:00, Friday to Sunday'],
    ['30 8 * * 1,3', 'At 08:30, Monday and Wednesday'],
    ['* * * * *', 'Every minute'],
    ['*/15 * * * *', 'Every 15 minutes'],
    ['*/7 * * * *', 'Every hour at minutes 0, 7, 14, 21, 28, 35, 42, 49 and 56'],
    ['0 * * * *', 'Every hour'],
    ['5 * * * *', 'Every hour at minute 5'],
    ['0 */2 * * *', 'Every 2 hours'],
    ['30 */6 * * *', 'At 00:30, 06:30, 12:30 and 18:30, every day'],
    ['15 */2 * * *', 'Every 2 hours at minute 15'],
    ['*/15 9-17 * * 1-5', 'Every 15 minutes, from 09:00 to 17:45, Monday to Friday'],
    ['* 9 * * *', 'Every minute, from 09:00 to 09:59'],
    ['0 8,10,12,14,16 * * *', 'Every 2 hours, from 08:00 to 16:00'],
    ['0 9-17/2 * * 1-5', 'Every 2 hours, from 09:00 to 17:00, Monday to Friday'],
    ['0 8,9,11,15,20 * * *', 'Every hour, during the hours 08, 09, 11, 15 and 20'],
    ['0 9 1 * *', 'At 09:00, on day 1 of the month'],
    ['0 9 1-7 1,7 *', 'At 09:00, on days 1 to 7 of January and July'],
    ['0 9 * 12 *', 'At 09:00, every day in December'],
    ['0 9 1 * 1', 'At 09:00, on day 1 of the month, and also Monday'],
    ['0 9 1 1 1', 'At 09:00, on day 1 of January, and also Monday in January'],
    ['0 9 1-31 * 1', 'At 09:00, every day'],
    ['0 9 1 * 0-6', 'At 09:00, every day'],
    ['0 9 */10 * 1,3', 'At 09:00, on days 1, 11, 21 and 31 of the month, only if Monday or Wednesday'],
    ['0 9 */1 * 1', 'At 09:00, Monday'],
  ])('%s', (expression, words) => {
    expect(cronInWords(expression)).toBe(words)
  })

  it('words an interval and a single date', () => {
    expect(timingInWords({ _tag: 'interval', minutes: 90 })).toBe('Every 90 minutes')
    expect(timingInWords({ _tag: 'interval', minutes: 2880 })).toBe('Every 2 days')
    expect(timingInWords({ _tag: 'once', at: Date.parse('2026-12-31T08:00:00Z') }, 'Europe/Rome')).toBe(
      'Once, Thu, Dec 31, 2026, 09:00',
    )
  })
})

describe('cron problems', () => {
  it.each([
    ['', null, 'Enter five fields', undefined],
    ['0 25 * * *', 'hour', 'Hour must be between 0 and 23.', undefined],
    ['0 9 0 * *', 'day', 'Day must be between 1 and 31.', undefined],
    ['0 9 * foo *', 'month', `Month can't be "foo"`, undefined],
    ['0 9 ? * 1', 'day', 'Use * for any', '0 9 * * 1'],
    ['0 9 L * *', 'day', `can't use L`, undefined],
    ['0 22-6 * * *', 'hour', 'goes backwards', '0 22-23,0-6 * * *'],
    ['0 9 * * 5-1', 'weekday', 'goes backwards', '0 9 * * 5-6,0-1'],
    ['0 9 * * 7-2', 'weekday', 'goes backwards', '0 9 * * 0-2'],
    ['0 9 * * 1,', 'weekday', 'extra comma', '0 9 * * 1'],
    ['*/0 * * * *', 'minute', 'every 1 to 59', undefined],
    ['0 9 * *', 'weekday', 'Add weekday', '0 9 * * *'],
    ['0 9', 'day', 'Add day, month and weekday', '0 9 * * *'],
    ['0 0 9 * * *', null, 'no field for seconds', '0 9 * * *'],
    ['0 9 * * 1-5 *', null, 'seconds or years', undefined],
    ['TZ=UTC 0 9 * * *', null, 'Remove TZ=UTC', '0 9 * * *'],
    ['0 22-6/2 * * *', 'hour', 'Write 22-23/2,0-6/2 instead', undefined],
    ['0 9 1,,99 * *', 'day', 'extra comma', undefined],
    ['0 9 ? * 9', 'day', 'Use * for any', undefined],
    ['0 9 31 2', 'weekday', 'Add weekday', undefined],
    ['@daily', null, 'five fields', '0 0 * * *'],
    ['@reboot', null, 'not supported', undefined],
    ['0 0 31 2 *', 'day', 'never comes', undefined],
  ])('%j', (expression, field, message, suggestion) => {
    const problem = cronProblem(expression)
    expect(problem).toMatchObject({ field })
    expect(problem?.message).toContain(message)
    expect(problem?.suggestion).toBe(suggestion)
    if (suggestion) expect(cronProblem(suggestion)).toBeNull()
  })

  it('agrees with the parser on every kind of field', () => {
    const items = [
      '*',
      '0',
      '1',
      '7',
      '8',
      '12',
      '13',
      '31',
      '32',
      '59',
      '60',
      '1-5',
      '5-1',
      '*/5',
      '*/0',
      '*/40',
      '3/2',
    ]
    const odd = [
      'mon',
      'SUN-TUE',
      'jan',
      'feb-apr',
      '1,2',
      ',1',
      '1-',
      '-1',
      'x',
      '?',
      'L',
      '+1',
      '1.5',
      '1-3/2',
      '1/2/3',
      '5-7',
    ]
    const wrong: Array<string> = []
    for (let field = 0; field < 5; field += 1)
      for (const item of [...items, ...odd]) {
        const expression = ['*', '*', '*', '*', '*'].with(field, item).join(' ')
        const parsed = Result.isSuccess(Cron.parse(expression, 'UTC')) && parseCron(expression) !== null
        if ((cronProblem(expression) === null) !== parsed) wrong.push(expression)
      }
    expect(wrong).toEqual([])
  })
})

describe('daily times and previews', () => {
  it('says every day exactly when it starts every day', () => {
    const days = ['*', '*/1', '*/2', '1-31', '1', '1,15']
    const weekdays = ['*', '*/1', '*/2', '0-6', '1', '1-5']
    for (const day of days)
      for (const weekday of weekdays) {
        const expression = `0 9 ${day} * ${weekday}`
        const starts = upcomingTimes(
          { _tag: 'cron', expression },
          { now: Date.parse('2027-01-01T00:00:00Z'), timeZone: 'UTC' },
          31,
        )
        const everyDay = starts.at(-1) === Date.parse('2027-01-31T09:00:00Z')
        expect([expression, cronInWords(expression)?.endsWith('every day')]).toEqual([expression, everyDay])
      }
  })

  it('stores a daily time as cron and reads it back', () => {
    const time = { hour: 9, minute: 5, weekdays: [1, 2, 3] }
    expect(dailyCron(time)).toBe('5 9 * * 1-3')
    expect(readDailyCron(dailyCron(time))).toEqual(time)
    expect(readDailyCron('0 9 * * *')?.weekdays).toHaveLength(7)
    expect(readDailyCron('0 9 1 * *')).toBeNull()
    expect(readDailyCron('*/5 9 * * *')).toBeNull()
  })

  it('lists the next starts in the time zone of the computer', () => {
    const now = Date.parse('2026-12-30T10:00:00Z')
    expect(
      upcomingTimes({ _tag: 'cron', expression: '0 9 * * *' }, { now, timeZone: 'Europe/Rome' }, 2).map(at =>
        new Date(at).toISOString(),
      ),
    ).toEqual(['2026-12-31T08:00:00.000Z', '2027-01-01T08:00:00.000Z'])
    expect(upcomingTimes({ _tag: 'once', at: now - 1 }, { now, timeZone: 'UTC' }, 3)).toEqual([])
  })
})
