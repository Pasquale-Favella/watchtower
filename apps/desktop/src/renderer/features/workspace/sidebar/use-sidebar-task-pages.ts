import { useAtomValue } from '@effect/atom-react'
import { useMemo } from 'react'

import { resultErrorMessage } from '@/renderer/platform/hooks/use-remote-query.js'

import { type SidebarTaskPageRef, sidebarTaskPagesAtom, sidebarTaskPagesKey } from './sidebar-task-pages-atoms.js'

/** Reads only: each page is kept live by its own SidebarTaskPageRefresh. */
export function useSidebarTaskPages(pages: ReadonlyArray<SidebarTaskPageRef>) {
  const { loaded, failures } = useAtomValue(sidebarTaskPagesAtom(sidebarTaskPagesKey(pages)))
  const taskErrors = useMemo(
    () =>
      failures.map(failure => ({
        projectId: failure.projectId,
        error: resultErrorMessage(failure.result) ?? 'Unable to load data. Try again.',
      })),
    [failures],
  )
  return { loadedTasks: loaded, taskErrors }
}
