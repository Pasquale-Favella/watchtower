import type { ProjectId, TaskId, TaskStatus } from '@watchtower/shared/schemas/workspace'
import { describe, expect, it } from 'vitest'

import {
  type LoadedTasksByProject,
  nextSidebarPages,
  type SidebarTask,
  type SidebarTaskPage,
  withTasksPage,
} from '@/renderer/features/workspace/sidebar/sidebar-task-pages.js'
import {
  closeRevealedSection,
  revealTaskSection,
  sectionFetchesMore,
  sectionIsExpanded,
  sidebarRowLimit,
  sidebarRowsWithin,
  sidebarTaskSections,
} from '@/renderer/features/workspace/sidebar/sidebar-task-sections.js'

const projectA = 'a' as ProjectId
const projectB = 'b' as ProjectId

function chat(
  id: string,
  status: TaskStatus = 'open',
  runtime: Partial<SidebarTask['runtime']> = {},
  hour = 10,
): SidebarTask {
  return {
    id: id as TaskId,
    projectId: projectA,
    title: id,
    description: '',
    status,
    createdAt: '2026-11-17T09:00:00Z',
    updatedAt: `2026-11-17T${hour}:00:00Z`,
    runtime: { runStatus: null, pendingRequestKind: null, latestRun: null, ...runtime },
  }
}

const ids = (tasks: ReadonlyArray<SidebarTask>) => tasks.map(task => task.id)

describe('sidebar chat sections', () => {
  it('lists Needs attention, then Ready, then the other groups, and skips the empty ones', () => {
    const sections = sidebarTaskSections([
      chat('archived', 'archived'),
      chat('completed', 'completed'),
      chat('running', 'open', { runStatus: 'running' }),
      chat('ready'),
      chat('blocked', 'blocked'),
      chat('approval', 'open', { pendingRequestKind: 'approval' }),
    ])
    expect(sections.map(section => section.id)).toEqual([
      'attention',
      'open',
      'working',
      'blocked',
      'completed',
      'archived',
    ])
    expect(sidebarTaskSections([chat('ready')]).map(section => section.id)).toEqual(['open'])
  })

  it('puts the most recently active chat of a section first', () => {
    const [ready] = sidebarTaskSections([chat('old', 'open', {}, 10), chat('new', 'open', {}, 12)])
    expect(ids(ready?.tasks ?? [])).toEqual(['new', 'old'])
  })

  it('collapses only Completed and Archived until the user chooses otherwise', () => {
    expect(sectionIsExpanded({}, 'attention')).toBe(true)
    expect(sectionIsExpanded({}, 'working')).toBe(true)
    expect(sectionIsExpanded({}, 'completed')).toBe(false)
    expect(sectionIsExpanded({}, 'archived')).toBe(false)
    expect(sectionIsExpanded({ archived: true, attention: false }, 'archived')).toBe(true)
    expect(sectionIsExpanded({ archived: true, attention: false }, 'attention')).toBe(false)
  })

  it('fetches older chats for Ready and the settled groups only', () => {
    expect((['open', 'completed', 'archived'] as const).every(sectionFetchesMore)).toBe(true)
    expect((['attention', 'working', 'inProgress'] as const).some(sectionFetchesMore)).toBe(false)
  })

  it('reveals a group once per selection, so closing it afterwards holds', () => {
    const start = { section: undefined, taskId: null, opened: new Set<never>() }
    const revealed = revealTaskSection(start, 'completed', 'child' as TaskId)
    expect([...revealed.opened]).toEqual(['completed'])
    const closed = closeRevealedSection(revealed, 'completed')
    expect(revealTaskSection(closed, 'completed', 'child' as TaskId)).toBe(closed)
    expect([...revealTaskSection(closed, 'completed', 'other-child' as TaskId).opened]).toEqual(['completed'])
  })

  it('shows the first rows and keeps the selected chat listed beyond them', () => {
    const tasks = Array.from({ length: 15 }, (_, index) => chat(`chat-${index}`))
    const limit = sidebarRowLimit(0, false)
    expect(sidebarRowsWithin(tasks, limit, null)).toHaveLength(10)
    expect(ids(sidebarRowsWithin(tasks, limit, 'chat-13')).at(-1)).toBe('chat-13')
    expect(sidebarRowsWithin(tasks, limit, 'chat-3')).toHaveLength(10)
    expect(ids(sidebarRowsWithin(tasks, 0, 'chat-3'))).toEqual(['chat-3'])
    expect(sidebarRowsWithin(tasks, sidebarRowLimit(1, false), null)).toHaveLength(15)
    expect(sidebarRowLimit(0, true)).toBeGreaterThan(sidebarRowLimit(1, false))
  })
})

describe('what Show more can fetch', () => {
  const page = (id: string, nextAfterId: string | null): SidebarTaskPage =>
    ({ items: [chat(id)], total: 2, nextAfterId }) as SidebarTaskPage
  const base = {
    projectIds: [projectA, projectB],
    requestedCursors: (): ReadonlyArray<string | null> => [null],
    failedProjectIds: new Set<ProjectId>(),
    projectsLoading: false,
    projectsAfterId: null,
  }
  const first: LoadedTasksByProject = withTasksPage({}, projectA, null, page('a-1', 'a-1'))
  const both = withTasksPage(first, projectB, null, page('b-1', null))

  it('waits for the first page of every Project', () => {
    expect(nextSidebarPages({ ...base, loadedTasks: first })).toEqual({ _tag: 'Loading' })
    expect(nextSidebarPages({ ...base, loadedTasks: both, projectsLoading: true })).toEqual({ _tag: 'Loading' })
  })

  it('offers the next chat page, then waits while it loads', () => {
    expect(nextSidebarPages({ ...base, loadedTasks: both, projectsAfterId: projectB })).toEqual({
      _tag: 'Available',
      tasks: [{ projectId: projectA, afterId: 'a-1' }],
      projectsAfterId: null,
    })
    expect(nextSidebarPages({ ...base, loadedTasks: both, requestedCursors: () => [null, 'a-1'] })).toEqual({
      _tag: 'Loading',
    })
  })

  it('moves on to the next Projects once every chat page is loaded, then ends', () => {
    const loadedTasks = withTasksPage(both, projectA, 'a-1', page('a-2', null))
    expect(nextSidebarPages({ ...base, loadedTasks, projectsAfterId: projectB })).toEqual({
      _tag: 'Available',
      tasks: [],
      projectsAfterId: projectB,
    })
    expect(nextSidebarPages({ ...base, loadedTasks })).toEqual({ _tag: 'Exhausted' })
  })

  it('does not wait for a page whose read failed', () => {
    const requestedCursors = () => [null, 'a-1']
    const failedProjectIds = new Set([projectA])
    expect(nextSidebarPages({ ...base, loadedTasks: both, requestedCursors, failedProjectIds })).toEqual({
      _tag: 'Exhausted',
    })
  })
})
