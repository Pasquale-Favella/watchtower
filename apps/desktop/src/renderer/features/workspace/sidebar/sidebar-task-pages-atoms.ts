import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'

import { workspaceTasksForSidebar } from '../workspace-atoms.js'
import { type LoadedTasksByProject, type SidebarTaskPage, withTasksPage } from './sidebar-task-pages.js'

/** One cursor page of one Project's chats that the sidebar keeps live. */
export interface SidebarTaskPageRef {
  readonly projectId: ProjectId
  readonly afterId: string | null
}

export interface SidebarTaskPageFailure {
  readonly projectId: ProjectId
  readonly result: AsyncResult.AsyncResult<SidebarTaskPage, unknown>
}

/** Every live page merged per Project, plus the pages whose last read failed. */
export interface SidebarTaskPages {
  readonly loaded: LoadedTasksByProject
  readonly failures: ReadonlyArray<SidebarTaskPageFailure>
}

/** The family key for an ordered list of pages: their Project and cursor, in sidebar order. */
export function sidebarTaskPagesKey(pages: ReadonlyArray<SidebarTaskPageRef>): string {
  return JSON.stringify(pages.map(page => [page.projectId, page.afterId]))
}

/**
 * Merges the sidebar's cursor pages straight from their query slots, so the list is derived from the store instead of
 * being pushed up page by page. A page counts once its loader has selected the request; a failed refresh keeps the
 * page's last success and reports the failure.
 */
export const sidebarTaskPagesAtom = Atom.family((key: string) =>
  Atom.readable((get): SidebarTaskPages => {
    const pages = JSON.parse(key) as ReadonlyArray<readonly [ProjectId, string | null]>
    let loaded: LoadedTasksByProject = {}
    const failures: Array<SidebarTaskPageFailure> = []
    for (const [projectId, afterId] of pages) {
      const slot = workspaceTasksForSidebar(projectId, afterId)
      if (get(slot.requestAtom) === null) continue
      const result = get(slot.resultAtom)
      const page = AsyncResult.value(result)
      if (Option.isSome(page))
        loaded = withTasksPage(loaded, projectId, afterId, {
          ...page.value,
          items: page.value.items.filter(task => task.projectId === projectId),
        })
      if (result._tag === 'Failure') failures.push({ projectId, result })
    }
    return { loaded, failures }
  }),
)
