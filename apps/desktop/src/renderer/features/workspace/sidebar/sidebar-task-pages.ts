import type { ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceTaskReadPage } from '@watchtower/shared/schemas/workspace-store'

import { appendUniquePage } from '../projects/project-ui.js'

export type SidebarTaskPage = WorkspaceTaskReadPage
export type SidebarTask = SidebarTaskPage['items'][number]

export type LoadedTaskGroup = {
  readonly items: SidebarTaskPage['items']
  readonly nextAfterId: TaskId | null
  readonly pages: Readonly<Record<string, SidebarTaskPage>>
}

export type LoadedTasksByProject = Readonly<Record<string, LoadedTaskGroup>>

export const SIDEBAR_TASK_PAGE_SIZE = 30
const FIRST_TASK_PAGE_KEY = '\u0000first'

export function taskPageKey(afterId: string | null): string {
  return afterId ?? FIRST_TASK_PAGE_KEY
}

export function nextUnloadedTaskCursor(pages: Readonly<Record<string, SidebarTaskPage>>): TaskId | null {
  let cursor: TaskId | null = null
  const visited = new Set<string>()
  while (true) {
    const key = taskPageKey(cursor)
    if (visited.has(key)) return cursor
    visited.add(key)
    const page = pages[key]
    if (!page?.nextAfterId) return null
    cursor = page.nextAfterId
    if (pages[taskPageKey(cursor)] === undefined) return cursor
  }
}

export function withTasksPage(
  current: LoadedTasksByProject,
  projectId: ProjectId,
  afterId: string | null,
  page: SidebarTaskPage,
): LoadedTasksByProject {
  const pages = { ...current[projectId]?.pages, [taskPageKey(afterId)]: page }
  const items = Object.values(pages).reduce<SidebarTaskPage['items']>(
    (loaded, pageValue) => appendUniquePage(loaded, pageValue.items),
    [],
  )
  return { ...current, [projectId]: { items, nextAfterId: nextUnloadedTaskCursor(pages), pages } }
}

export function nextTaskCursorToRequest(
  group: LoadedTaskGroup | undefined,
  requested: ReadonlyArray<string | null>,
): TaskId | null {
  const next = group?.nextAfterId ?? null
  return next && !requested.includes(next) ? next : null
}

export type SidebarNextPages =
  | { readonly _tag: 'Loading' }
  | {
      readonly _tag: 'Available'
      readonly tasks: ReadonlyArray<{ readonly projectId: ProjectId; readonly afterId: TaskId }>
      readonly projectsAfterId: ProjectId | null
    }
  | { readonly _tag: 'Exhausted' }

/** A page whose read failed is neither loading nor available: waiting for it would never end. */
export function nextSidebarPages(source: {
  readonly projectIds: ReadonlyArray<ProjectId>
  readonly loadedTasks: LoadedTasksByProject
  readonly requestedCursors: (projectId: ProjectId) => ReadonlyArray<string | null>
  readonly failedProjectIds: ReadonlySet<ProjectId>
  readonly projectsLoading: boolean
  readonly projectsAfterId: ProjectId | null
}): SidebarNextPages {
  if (source.projectsLoading) return { _tag: 'Loading' }
  const tasks: Array<{ projectId: ProjectId; afterId: TaskId }> = []
  for (const projectId of source.projectIds) {
    const group = source.loadedTasks[projectId]
    const afterId = nextTaskCursorToRequest(group, source.requestedCursors(projectId))
    if (afterId) tasks.push({ projectId, afterId })
    else if ((!group || group.nextAfterId) && !source.failedProjectIds.has(projectId)) return { _tag: 'Loading' }
  }
  if (tasks.length > 0) return { _tag: 'Available', tasks, projectsAfterId: null }
  return source.projectsAfterId
    ? { _tag: 'Available', tasks, projectsAfterId: source.projectsAfterId }
    : { _tag: 'Exhausted' }
}
