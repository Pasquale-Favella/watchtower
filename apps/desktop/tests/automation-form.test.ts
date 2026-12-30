import { describe, expect, it } from 'vitest'

import { changedSince, keepLatest } from '../src/renderer/features/automations/automation-edit'
import {
  lastRunText,
  nearTime,
  nearTimes,
  nextRunText,
  runResult,
  soonestStart,
} from '../src/renderer/features/automations/automation-status'
import {
  fieldAt,
  fieldRange,
  isMidField,
  isUnfinished,
  padTo,
  pastedCron,
} from '../src/renderer/features/automations/cron-field'
import {
  editTiming,
  newTimingDraft,
  nextStarts,
  readTiming,
  timingDraftOf,
} from '../src/renderer/features/automations/timing-draft'

const NOW = new Date(2026, 11, 30, 10, 0).getTime()

describe('cron field', () => {
  it('knows the field under the caret', () => {
    const text = '0 9-17  * * 1-5'
    expect([0, 1, 2, 5, 6, 7, 9, 11, 12, 15].map(caret => fieldAt(text, caret))).toEqual([
      'minute',
      'minute',
      'hour',
      'hour',
      'hour',
      'day',
      'day',
      'month',
      'weekday',
      'weekday',
    ])
    expect(fieldAt('', 0)).toBe('minute')
    expect(fieldAt('0 9 ', 4)).toBe('day')
    expect(fieldAt('0 0 9 * * *', 11)).toBeNull()
  })

  it('selects a field, or the end when it is not there yet', () => {
    expect(fieldRange('0 9-17 * *', 'hour')).toEqual({ start: 2, end: 6 })
    expect(fieldRange('0 9', 'weekday')).toEqual({ start: 3, end: 3 })
  })

  it.each([
    ['0 9 * * 1-5', '0 9 * * 1-5'],
    ['  0  9 *\t* 1-5 \n', '0 9 * * 1-5'],
    ['"0 9 * * 1-5"', '0 9 * * 1-5'],
    ["- cron: '0 9 * * 1-5' # weekdays", '0 9 * * 1-5'],
    ['# every morning\n0 9 * * MON-FRI /usr/bin/backup --all', '0 9 * * MON-FRI'],
    ['0 0 9 * * *', '0 0 9 * * *'],
    ['@daily', '@daily'],
    ['{ "schedule": "0 9 * * *", "timezone": "Europe/Rome" }', 'TZ=Europe/Rome 0 9 * * *'],
    ['{ "timezone": "Europe/Rome", "schedule": "0 9 * * *" }', 'TZ=Europe/Rome 0 9 * * *'],
    ["schedule: '0 9 * * *'\ntimezone: Europe/Rome # local", 'TZ=Europe/Rome 0 9 * * *'],
    ['export TZ=UTC\n0 9 * * *', 'TZ=UTC 0 9 * * *'],
    ['tz: Europe/Rome\ncron: 0 9 * * *', 'TZ=Europe/Rome 0 9 * * *'],
    ['CRON_TZ=UTC 0 9 * * * /bin/x', 'TZ=UTC 0 9 * * *'],
    ['0 9 * * * TZ=UTC /bin/x', '0 9 * * *'],
    ['0 9 * * * run --x timezone=UTC', '0 9 * * *'],
    ["{ pattern: '0 9 * * *', tz: 'Europe/Rome' }", 'TZ=Europe/Rome 0 9 * * *'],
    ['CRON_TZ=UTC @daily', 'TZ=UTC @daily'],
    ["schedule:\n  - cron: '30 5 * * 1,3'", '30 5 * * 1,3'],
    ['SHELL=/bin/bash\nMAILTO=me\n0 9 * * * npm run report', '0 9 * * *'],
    ['{ "schedule": "*/5 * * * *", "path": "/api" }', '*/5 * * * *'],
    ['cron = 0 9 1 JAN *', '0 9 1 JAN *'],
    ['0 9', null],
    ['Check the open pull requests', null],
    ["0 0 * * * echo '1 2 3 4 5'", '0 0 * * *'],
    ['0 9 * * 1-5 notify "@channel standup"', '0 9 * * 1-5'],
    ['- 0 9 * * 1-5', '0 9 * * 1-5'],
    ['“0 9 * * 1-5”', '0 9 * * 1-5'],
    ['0 9 * * 1-5;', '0 9 * * 1-5'],
    ['* * * * *', '* * * * *'],
    ['TZ=UTC 0 9 * * *', 'TZ=UTC 0 9 * * *'],
    ['0 9 * * Monday', '0 9 * * Monday'],
    ['0 9 L * *', '0 9 L * *'],
    ['12 tests', null],
    ['CRON_TZ=America/New_York\n0 9 * * *', 'TZ=America/New_York 0 9 * * *'],
    ["schedule: '0 9 * * *'\ntimezone: 'Europe/Rome'", 'TZ=Europe/Rome 0 9 * * *'],
  ])('reads the pasted %j', (pasted, expression) => {
    expect(pastedCron(pasted)).toBe(expression)
  })
})

describe('an expression still being typed', () => {
  const typed = (value: string) => isUnfinished(value, fieldAt(value, value.length))

  it.each([
    '',
    '0',
    '0 9 ',
    '0 9 * *',
    '0 9-',
    '0 9 * * 1,',
    '*/',
    '0 9 * * M',
    '0 9 * * MON-F',
    '0 9-1',
    '0 22-2',
    '@',
    '@dail',
  ])('waits for the rest of %j', value => {
    expect(typed(value)).toBe(true)
  })

  it.each(['0 25', '0 9 * * 1-5', '60', '0 9 * * MOX', '0 22-6', '0 9 * * 5-1', '@noon'])(
    'judges %j at once',
    value => {
      expect(typed(value)).toBe(false)
    },
  )

  it('fills the fields before the one the user picks', () => {
    expect(padTo('0 9', 'weekday')).toBe('0 9 * * ')
    expect(padTo('0 9', 'day')).toBe('0 9 ')
    expect(padTo('0 9 * * 1', 'hour')).toBe('0 9 * * 1')
    expect(fieldAt('0 9 * * ', 8)).toBe('weekday')
  })

  it('offers no fix in the middle of a field, only for missing ones', () => {
    expect(isMidField('0 9-1 * * 1-5', 'hour')).toBe(true)
    expect(isMidField('0 9', 'hour')).toBe(false)
  })

  it('does not wait for a field the caret has left', () => {
    expect(isUnfinished('0 9- * * *', 'day')).toBe(false)
  })
})

describe('timing form', () => {
  const draft = newTimingDraft(NOW)

  it('reads each way to say when', () => {
    expect(readTiming(draft)).toEqual({ _tag: 'cron', expression: '0 9 * * 1-5' })
    expect(readTiming({ ...draft, mode: 'interval', every: '2' })).toEqual({ _tag: 'interval', minutes: 120 })
    expect(readTiming({ ...draft, mode: 'once' })).toEqual({
      _tag: 'once',
      at: new Date(2026, 11, 31, 9, 0).getTime(),
    })
    expect(readTiming({ ...draft, mode: 'cron', cron: ' 0  9 * * * ' })).toEqual({
      _tag: 'cron',
      expression: '0 9 * * *',
    })
  })

  it.each([
    [{ mode: 'interval', every: '1.5', unit: 'minutes' }, 'whole number'],
    [{ mode: 'interval', every: '' }, 'whole number'],
    [{ mode: 'interval', every: '8', unit: 'days' }, '7 days'],
    [{ mode: 'daily', time: '' }, 'time'],
    [{ mode: 'daily', weekdays: [] }, 'at least one day'],
    [{ mode: 'once', date: '' }, 'date and a time'],
    [{ mode: 'cron', cron: '0 25 * * *' }, 'between 0 and 23'],
  ] as const)('says what is missing in %j', (change, message) => {
    expect(readTiming({ ...draft, ...change })).toMatchObject({
      _tag: 'problem',
      message: expect.stringContaining(message) as string,
    })
  })

  it('opens a saved timing in the way it was written', () => {
    const roundTrip = (timing: Parameters<typeof timingDraftOf>[0]) => readTiming(timingDraftOf(timing, NOW))
    for (const timing of [
      { _tag: 'interval', minutes: 90 },
      { _tag: 'interval', minutes: 2880 },
      { _tag: 'once', at: new Date(2027, 0, 5, 10, 30).getTime() },
      { _tag: 'cron', expression: '30 8 * * 1' },
      { _tag: 'cron', expression: '*/15 9-17 * * 1-5' },
    ] as const)
      expect(roundTrip(timing)).toEqual(timing)
    expect(timingDraftOf({ _tag: 'cron', expression: '30 8 * * 1' }, NOW)).toMatchObject({
      mode: 'daily',
      time: '08:30',
    })
    expect(timingDraftOf({ _tag: 'interval', minutes: 2880 }, NOW)).toMatchObject({ every: '2', unit: 'days' })
  })

  it('keeps Daily and Cron on the same time, through any tab', () => {
    const cron = editTiming({ ...draft, mode: 'cron' }, { cron: '45 7 * * 6' })
    const daily = editTiming(editTiming(cron, { mode: 'once' }), { mode: 'daily' })
    expect(daily).toMatchObject({ time: '07:45', weekdays: [6], cron: '45 7 * * 6' })
    expect(editTiming(editTiming(daily, { time: '08:15' }), { mode: 'once' }).cron).toBe('15 8 * * 6')
  })

  it('leaves an expression Daily cannot say as the user typed it', () => {
    const typed = editTiming({ ...draft, mode: 'cron' }, { cron: '*/7 9-17 * * 1-5' })
    expect(editTiming(editTiming(typed, { mode: 'daily' }), { time: '10:00' }).cron).toBe('*/7 9-17 * * 1-5')
  })

  it('continues the rhythm of an interval after the planned start has passed', () => {
    const minutes = (value: number) => NOW + value * 60_000
    const starts = (planned: number | null) => nextStarts({ _tag: 'interval', minutes: 5 }, NOW, planned)
    expect(starts(minutes(2))).toEqual([minutes(2), minutes(7), minutes(12)])
    expect(starts(minutes(-1))).toEqual([minutes(4), minutes(9), minutes(14)])
    expect(starts(null)).toEqual([minutes(5), minutes(10), minutes(15)])
  })
})

describe('an automation changed behind the form', () => {
  const opened = { name: 'Triage', prompt: 'Sort', timing: { _tag: 'interval', minutes: 60 }, enabled: true } as never
  const latest = { ...(opened as object), timing: { _tag: 'interval', minutes: 30 } } as never

  it('keeps the edit and the change of the other', () => {
    const draft = { ...(opened as object), prompt: 'Sort and label' } as never
    expect(keepLatest(draft, opened, latest)).toMatchObject({ prompt: 'Sort and label', timing: { minutes: 30 } })
    expect(changedSince(opened, latest)).toBe(true)
    expect(changedSince(opened, { ...(opened as object), enabled: false } as never)).toBe(false)
  })
})

describe('automation status', () => {
  const run = { id: 'r', scheduleId: 's', dueAt: NOW, agentRunId: null, settledAt: null } as never as Parameters<
    typeof runResult
  >[0]
  const at = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()

  it('names the day of a start', () => {
    const local = (...parts: [number, number, number, number]) => nearTime(new Date(...parts).getTime(), NOW)
    expect(local(2026, 11, 30, 15)).toBe('today 15:00')
    expect(local(2026, 11, 31, 9)).toBe('tomorrow 09:00')
    expect(local(2027, 0, 1, 9)).toBe('Fri 09:00')
    expect(local(2027, 0, 11, 9)).toBe('Jan 11, 2027 09:00')
  })

  it('names each day once', () => {
    const hours = [11, 13, 33, 35].map(hour => new Date(2026, 11, 30, hour).getTime())
    expect(nearTimes(hours, NOW)).toBe('today 11:00, 13:00, tomorrow 09:00, 11:00')
  })

  it('says how the last start went', () => {
    const last = (change: Partial<typeof run>) =>
      lastRunText({ lastRun: { ...run, createdAt: at(120), ...change } }, NOW).text
    expect(last({ status: 'started', agentRunStatus: 'completed' })).toBe('Finished, 2h ago')
    expect(last({ status: 'started', agentRunStatus: 'running' })).toBe('Running…')
    expect(last({ status: 'skipped', reason: 'busy' })).toBe('Skipped: previous run still open, 2h ago')
    expect(lastRunText({ lastRun: null }, NOW).text).toBe('Not run yet')
  })

  it('says when it starts next', () => {
    const view = {
      enabled: true,
      nextDueAt: NOW + 24 * 60_000,
      timing: { _tag: 'interval', minutes: 60 },
      lastRun: null,
    }
    expect(nextRunText(view as never, NOW)).toBe('Next: today 10:24')
    expect(nextRunText({ ...view, enabled: false, nextDueAt: null } as never, NOW)).toBe('Paused')
    const once = { enabled: false, nextDueAt: null, timing: { _tag: 'once', at: NOW - 1 }, lastRun: run }
    expect(nextRunText(once as never, NOW)).toBe('Done')
    expect(soonestStart([view, once] as never, NOW)).toBe('next 24m')
    expect(soonestStart([once] as never, NOW)).toBeNull()
  })
})
