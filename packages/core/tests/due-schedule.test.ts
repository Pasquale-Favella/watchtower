import { parseCron } from '@watchtower/shared/cron-expression'
import type { ScheduleTiming } from '@watchtower/shared/schemas/schedule'
import { describe, expect, it } from 'vitest'

import { correctedDueAt, nextDueAt, planDue, staleStart } from '../src/domain/scheduling/due-schedule.js'

const ms = (iso: string) => Date.parse(iso)
const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString())
const every = (minutes: number) => ({ _tag: 'interval' as const, minutes })
const cron = (expression: string) => ({ _tag: 'cron' as const, expression })
const nextCron = (expression: string, now: string, timeZone = 'Europe/Rome') =>
  iso(nextDueAt(cron(expression), { from: ms(now), now: ms(now), timeZone }))

describe('due schedules', () => {
  it('counts an interval from its due time, so a late start does not drift', () => {
    const dueAt = ms('2026-12-30T10:00:00Z')
    const plan = planDue(every(30), { dueAt, now: dueAt + 4_000, timeZone: 'UTC' })
    expect({ ...plan, nextDueAt: iso(plan.nextDueAt) }).toEqual({ start: true, nextDueAt: '2026-12-30T10:30:00.000Z' })
  })

  it('drops a fixed time whose start waited too long, never an interval', () => {
    const claimedAt = ms('2026-12-30T08:00:00Z')
    expect(staleStart(cron('0 9 * * *'), claimedAt, claimedAt + 10 * 60_000)).toBe(false)
    expect(staleStart(cron('0 9 * * *'), claimedAt, claimedAt + 11 * 60_000)).toBe(true)
    expect(staleStart(every(30), claimedAt, claimedAt + 9 * 3_600_000)).toBe(false)
  })

  it('covers every missed interval with one start', () => {
    const plan = planDue(every(30), {
      dueAt: ms('2026-12-30T10:00:00Z'),
      now: ms('2026-12-30T18:10:00Z'),
      timeZone: 'UTC',
    })
    expect({ ...plan, nextDueAt: iso(plan.nextDueAt) }).toEqual({ start: true, nextDueAt: '2026-12-30T18:30:00.000Z' })
  })

  it('waits a whole interval when the clock moved back', () => {
    const from = ms('2026-12-30T10:00:00Z')
    expect(iso(nextDueAt(every(30), { from, now: from - 3_600_000, timeZone: 'UTC' }))).toBe('2026-12-30T10:30:00.000Z')
  })

  it.each([
    ['2026-12-30T08:10:00Z', true],
    ['2026-12-30T08:10:01Z', false],
  ])('starts a fixed time up to ten minutes late: %s', (now, start) => {
    const dueAt = ms('2026-12-30T08:00:00Z')
    expect(planDue(cron('0 9 * * *'), { dueAt, now: ms(now), timeZone: 'Europe/Rome' })).toEqual({
      start,
      nextDueAt: ms('2026-12-31T08:00:00Z'),
    })
    expect(planDue({ _tag: 'once', at: dueAt }, { dueAt, now: ms(now), timeZone: 'UTC' })).toEqual({
      start,
      nextDueAt: null,
    })
  })

  it('starts a cron time inside the grace after an earlier one was missed', () => {
    const missed = { dueAt: ms('2026-12-30T08:00:00Z'), timeZone: 'Europe/Rome' }
    expect(planDue(cron('0 9 * * *'), { ...missed, now: ms('2026-12-31T08:05:00Z') })).toEqual({
      start: true,
      nextDueAt: ms('2027-01-01T08:00:00Z'),
    })
    expect(planDue(cron('0 9 * * *'), { ...missed, now: ms('2026-12-31T09:05:00Z') }).start).toBe(false)
  })

  it('brings a due time back when the clock went back, and moves a cron with the time zone', () => {
    const now = ms('2026-12-30T10:00:00Z')
    const corrected = (timing: ScheduleTiming, dueAt: string) =>
      iso(correctedDueAt(timing, { dueAt: ms(dueAt), now, timeZone: 'America/New_York' }))
    expect(corrected(every(30), '2026-12-30T10:20:00Z')).toBe('2026-12-30T10:20:00.000Z')
    expect(corrected(every(30), '2027-02-01T10:00:00Z')).toBe('2026-12-30T10:30:00.000Z')
    expect(corrected(cron('0 9 * * *'), '2026-12-31T08:00:00Z')).toBe('2026-12-30T14:00:00.000Z')
    expect(corrected({ _tag: 'once', at: now + 1 }, '2026-12-30T12:00:00Z')).toBe('2026-12-30T12:00:00.000Z')
  })

  it('keeps the local hour across both clock changes', () => {
    expect(nextCron('0 9 * * *', '2026-03-28T12:00:00Z')).toBe('2026-03-29T07:00:00.000Z')
    expect(nextCron('0 9 * * *', '2026-10-24T12:00:00Z')).toBe('2026-10-25T08:00:00.000Z')
  })

  it('starts once a day when the hour is skipped or repeated', () => {
    expect(nextCron('30 2 * * *', '2026-03-28T12:00:00Z')).toBe('2026-03-29T01:30:00.000Z')
    expect(nextCron('30 2 * * *', '2026-03-29T01:30:00Z')).toBe('2026-03-30T00:30:00.000Z')
    const first = nextCron('30 2 * * *', '2026-10-24T12:00:00Z')
    expect(first).toMatch(/^2026-10-25/)
    expect(nextCron('30 2 * * *', first ?? '')).toBe('2026-10-26T01:30:00.000Z')
  })

  it.each(['0 9 * * MON-FRI', '*/15 * * * *', '0 0 29 2 *', '0 9 * * 7', ' 0  9 * * * '])('reads %j', expression => {
    expect(parseCron(expression)).not.toBeNull()
  })

  it.each(['', '@daily', '0 9 * *', '0 0 9 * * *', '61 9 * * *', '0 0 31 2 *'])('refuses %j', expression => {
    expect(parseCron(expression)).toBeNull()
  })
})
