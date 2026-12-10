import { useAtomValue } from '@effect/atom-react'
import { useMemo } from 'react'

import { querySnapshot } from '@/renderer/platform/hooks/use-remote-query.js'

import { type SidebarTaskPageRef, sidebarTaskPagesAtom, sidebarTaskPagesKey } from './sidebar-task-pages-atoms.js'

/**
 * The sidebar's chats from every live cursor page, merged per Project, and one error per failed page. Each page is
 * kept live by its own SidebarTaskPageRefresh loader.
 */
export function useSidebarTaskPages(pages: ReadonlyArray<SidebarTaskPageRef>) {
  const { loaded, failures } = useAtomValue(sidebarTaskPagesAtom(sidebarTaskPagesKey(pages)))
  const taskErrors = useMemo(
    () =>
      failures.map(failure => ({
        projectId: failure.projectId,
        error: querySnapshot(failure.result).error ?? 'Unable to load data. Try again.',
      })),
    [failures],
  )
  return { loadedTasks: loaded, taskErrors }
}
