import { DIRECTOR_CHECK_RUN_PREFIX, type DirectorProposalView } from '@watchtower/shared/schemas/director'
import { describe, expect, it } from 'vitest'

import {
  activityDays,
  approvalRecord,
  inProject,
  matchesFilter,
  projectChoices,
  proposalLabel,
  resultText,
} from '@/renderer/features/director/proposal-view'

const proposal = (change: Partial<DirectorProposalView> = {}): DirectorProposalView => ({
  id: 'proposal-1' as never,
  taskId: 't-1' as never,
  conversationId: 'c-1' as never,
  afterRunId: 'r-1' as never,
  outcome: 'message',
  reason: 'It waits.',
  message: 'Go on.',
  sentMessage: 'Go on.',
  status: 'sent',
  approvedBy: 'director',
  createdAt: '2026-12-30T12:00:00Z',
  settledAt: '2026-12-30T12:00:00Z',
  projectId: 'p-1' as never,
  chatTitle: 'Chat',
  queued: false,
  result: null,
  ...change,
})

describe('Director activity', () => {
  it.each([
    [{}, 'Sent'],
    [{ outcome: 'retry', message: null, sentMessage: null }, 'Retried'],
    [{ approvedBy: 'user' }, 'Approved'],
    [{ approvedBy: 'user', sentMessage: 'Go on, with tests.' }, 'Corrected'],
    [{ approvedBy: 'user', outcome: 'needsUser', message: null }, 'Answered'],
    [{ status: 'waiting', outcome: 'needsUser', message: null }, 'Needs you'],
    [{ status: 'noted', outcome: 'finished' }, 'Finished'],
    [{ status: 'dismissed' }, 'Skipped by you'],
  ] as const)('names what happened: %j', (change, label) => {
    expect(proposalLabel(proposal(change)).text).toBe(label)
  })

  it('offers projects only when there is a choice, and keeps the chosen one', () => {
    const [site, api] = ['site' as never, 'api' as never]
    const items = [proposal({ projectId: site }), proposal({ projectId: api }), proposal({ projectId: site })]
    expect(projectChoices([site, api, site], null, items)).toEqual([
      { projectId: site, count: 2 },
      { projectId: api, count: 1 },
    ])
    expect(projectChoices([site, api], null)).toEqual([{ projectId: site }, { projectId: api }])
    expect(projectChoices([site], null)).toEqual([])
    expect(projectChoices([], api, [])).toEqual([{ projectId: api, count: 0 }])
    expect(inProject(items, null)).toBe(items)
  })

  it('tells what the chat did next', () => {
    const at = (status: 'completed' | 'failed' | 'running', finishedAt: string | null) =>
      resultText(proposal({ result: { status, finishedAt } }))
    expect(resultText(proposal({ queued: true }))).toBe('The message waits in the chat')
    expect(resultText(proposal())).toBe('The message left the queue without starting a turn')
    expect(at('running', null)).toBe('The chat is working on it')
    expect(at('completed', '2026-12-30T12:04:00Z')).toBe('The chat finished 4m later')
    expect(at('failed', '2026-12-30T15:00:00Z')).toBe('The turn failed 3h later')
    expect(resultText(proposal({ status: 'waiting' }))).toBeNull()
  })

  it('groups by day and filters', () => {
    const at = (day: number) => new Date(2026, 11, day, 12).toISOString()
    const items = [proposal({ createdAt: at(30) }), proposal({ createdAt: at(29) }), proposal({ createdAt: at(27) })]
    const days = activityDays(items, new Date(2026, 11, 30, 18).getTime())
    expect(days.map(day => [day.label, day.items.length])).toEqual([
      ['Today', 1],
      ['Yesterday', 1],
      ['Sunday, December 27', 1],
    ])
    expect(matchesFilter(proposal({ status: 'expired' }), 'closed')).toBe(true)
    expect(matchesFilter(proposal({ status: 'waiting' }), 'sent')).toBe(false)
  })

  it('counts unchanged approvals once there are enough answers', () => {
    const directorRunId = `${DIRECTOR_CHECK_RUN_PREFIX}1` as never
    const approved = proposal({ approvedBy: 'user', directorRunId })
    expect(approvalRecord([approved, approved, approved, approved])).toBeNull()
    expect(
      approvalRecord([
        approved,
        approved,
        approved,
        proposal({ status: 'dismissed', directorRunId }),
        approved,
        proposal(),
      ]),
    ).toBe('You approved 4 of the last 5 replies unchanged.')
    const ordered = proposal({ approvedBy: 'user', directorRunId: 'run-1' as never })
    const answered = proposal({ approvedBy: 'user', directorRunId, outcome: 'needsUser', message: null })
    expect(approvalRecord([ordered, answered, approved, approved, approved, approved])).toBeNull()
  })
})
