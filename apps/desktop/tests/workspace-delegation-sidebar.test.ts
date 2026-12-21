import type { TaskId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceTaskRuntimeSummary } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from 'vitest'

import {
  resolveSidebarTaskSelection,
  sidebarTaskMood,
  sidebarTaskPresentation,
} from '@/renderer/features/workspace/delegation/sidebar-delegation.js'

const childId = 'child' as TaskId
const parentId = 'parent' as TaskId

function runtime(overrides: Partial<WorkspaceTaskRuntimeSummary> = {}): WorkspaceTaskRuntimeSummary {
  return { runStatus: null, pendingRequestKind: null, latestRun: null, ...overrides }
}

describe('sidebar delegation rows', () => {
  it('puts a delegated approval ahead of a delegated question and the parent Run', () => {
    const state = sidebarTaskPresentation({
      status: 'open',
      runtime: runtime({
        pendingRequestKind: 'question',
        delegatedChildren: { total: 2, active: 2, attention: 2, approvals: 1, questions: 1 },
      }),
    })
    expect(state).toEqual({ section: 'attention', label: 'Pending approval', tone: 'amber', mood: 'approval' })
  })

  it('shows a delegated question while the parent is running', () => {
    const state = sidebarTaskPresentation({
      status: 'inProgress',
      runtime: runtime({
        runStatus: 'running',
        delegatedChildren: { total: 2, active: 1, attention: 1, approvals: 0, questions: 1 },
      }),
    })
    expect(state).toEqual({ section: 'attention', label: 'Awaiting input', tone: 'indigo', mood: 'question' })
  })

  it('shows Working when only Delegated Tasks are active', () => {
    const delegatedChildren = { total: 3, active: 2, attention: 0, approvals: 0, questions: 0 }
    expect(sidebarTaskPresentation({ status: 'blocked', runtime: runtime({ delegatedChildren }) })).toEqual({
      section: 'working',
      label: 'Working',
      tone: 'blue',
      mood: 'delegating',
    })
    expect(
      sidebarTaskPresentation({ status: 'blocked', runtime: runtime({ delegatedChildren, runStatus: 'starting' }) }),
    ).toMatchObject({ section: 'working', label: 'Starting' })
  })

  it('keeps archived parents in Archived even when their Delegated Tasks need attention', () => {
    expect(
      sidebarTaskPresentation({
        status: 'archived',
        runtime: runtime({ delegatedChildren: { total: 1, active: 1, attention: 1, approvals: 1, questions: 0 } }),
      }),
    ).toMatchObject({ section: 'archived', label: null, mood: null })
  })

  it('selects the parent row for a hidden Delegated Task and the child row when it is listed', () => {
    expect(resolveSidebarTaskSelection(childId, parentId, [{ id: parentId, status: 'open' }])).toBe(parentId)
    expect(resolveSidebarTaskSelection(childId, parentId, [{ id: parentId, status: 'archived' }])).toBe(childId)
    expect(resolveSidebarTaskSelection(childId, parentId, [{ id: childId, status: 'open' }])).toBe(childId)
    expect(resolveSidebarTaskSelection(childId, parentId, [])).toBe(childId)
    expect(resolveSidebarTaskSelection(childId, undefined, [])).toBe(childId)
  })
})

describe('sidebar row mascot moods', () => {
  const idle = { total: 0, active: 0, attention: 0, approvals: 0, questions: 0 }

  it('acts out the own Run status', () => {
    const cases = [
      ['queued', 'queued'],
      ['starting', 'starting'],
      ['running', 'working'],
      ['interruptRequested', 'stopping'],
      ['awaitingInput', 'question'],
      ['uncertain', 'alert'],
      ['recoveryRequired', 'alert'],
    ] as const
    for (const [runStatus, mood] of cases)
      expect(sidebarTaskMood({ status: 'inProgress', runtime: runtime({ runStatus }) }), runStatus).toBe(mood)
  })

  it('asks for approval or an answer before showing the Run', () => {
    expect(
      sidebarTaskMood({
        status: 'inProgress',
        runtime: runtime({ runStatus: 'running', pendingRequestKind: 'approval' }),
      }),
    ).toBe('approval')
    expect(
      sidebarTaskMood({
        status: 'inProgress',
        runtime: runtime({ runStatus: 'running', pendingRequestKind: 'question' }),
      }),
    ).toBe('question')
  })

  it('rolls up Delegated Task requests, attention and work', () => {
    const mood = (delegatedChildren: typeof idle) =>
      sidebarTaskMood({ status: 'open', runtime: runtime({ delegatedChildren }) })
    expect(mood({ ...idle, total: 1, active: 1, attention: 1, approvals: 1 })).toBe('approval')
    expect(mood({ ...idle, total: 1, active: 1, attention: 1, questions: 1 })).toBe('question')
    expect(mood({ ...idle, total: 1, attention: 1 })).toBe('alert')
    expect(mood({ ...idle, total: 2, active: 2 })).toBe('delegating')
    expect(
      sidebarTaskMood({
        status: 'open',
        runtime: runtime({ runStatus: 'running', delegatedChildren: { ...idle, total: 1, active: 1 } }),
      }),
    ).toBe('working')
  })

  it('keeps quiet lifecycle rows and archived rows calm', () => {
    for (const status of ['open', 'inProgress', 'blocked', 'inReview', 'completed'] as const)
      expect(sidebarTaskMood({ status, runtime: runtime() }), status).toBeNull()
    expect(
      sidebarTaskMood({
        status: 'archived',
        runtime: runtime({ runStatus: 'running', pendingRequestKind: 'approval' }),
      }),
    ).toBeNull()
  })
})
