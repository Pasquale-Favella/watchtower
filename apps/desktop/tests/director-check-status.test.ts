import type { DirectorOverview } from '@watchtower/shared/schemas/director'
import { describe, expect, it } from 'vitest'

import { automaticChecksText } from '@/renderer/features/director/check-status'

const at = (hours: number, minutes = 0) => new Date(2026, 11, 30, hours, minutes).getTime()
const last = (check: Partial<NonNullable<DirectorOverview['lastCheck']>>) => ({
  id: 'run-1' as never,
  scheduleId: 'director-check' as never,
  dueAt: at(10),
  status: 'skipped' as const,
  reason: null,
  agentRunId: null,
  createdAt: '2026-12-30T10:00:00Z',
  settledAt: null,
  ...check,
})

describe('automatic check status', () => {
  it('says that nothing runs by itself while checks are off', () => {
    expect(automaticChecksText('off', { nextCheckAt: null, lastCheck: last({}) }, at(10))).toMatch(/^Off/)
    expect(automaticChecksText('learning', { nextCheckAt: null, lastCheck: null }, at(10))).toMatch(
      /agent and a project/,
    )
  })

  it.each([
    [last({ status: 'started' }), 'read your stopped chats'],
    [last({ status: 'started', agentRunStatus: 'failed' }), "couldn't finish"],
    [last({ status: 'started', agentRunStatus: 'running' }), 'is still running'],
    [last({ status: 'started', agentRunStatus: 'uncertain' }), "couldn't finish"],
    [last({ reason: 'nothing-to-do' }), 'found no stopped chat'],
    [last({ reason: 'busy' }), 'was skipped because Director was still working'],
    [last({ status: 'failed', reason: 'unavailable' }), "couldn't start"],
  ])('explains the last check', (lastCheck, text) => {
    const status = automaticChecksText('learning', { nextCheckAt: at(10, 30), lastCheck }, at(10))
    expect(status).toMatch(/^Next check at 10:30/)
    expect(status).toContain(text)
  })

  it('names no past time for a check that is overdue', () => {
    expect(automaticChecksText('learning', { nextCheckAt: at(9), lastCheck: null }, at(10))).toBe(
      'Next check in a moment.',
    )
  })

  it('gives the time a late check really started', () => {
    const lastCheck = last({ status: 'started', dueAt: at(-6), createdAt: new Date(at(9, 1)).toISOString() })
    expect(automaticChecksText('learning', { nextCheckAt: at(10, 30), lastCheck }, at(10))).toMatch(/The one at 0?9:01/)
  })

  it('names the day of a check that is not today', () => {
    expect(automaticChecksText('learning', { nextCheckAt: at(34), lastCheck: null }, at(10))).toMatch(/10:00.* on .*31/)
  })
})
