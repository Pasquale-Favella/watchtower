import type { ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceProjectReadPage } from '@watchtower/shared/schemas/workspace-store'
import { FolderPlus, MessageCircle, Search, SquarePen, X } from 'lucide-react'
import { type ReactNode, useCallback, useMemo, useState } from 'react'

import { ErrorPanel } from '@/renderer/components/blocks/ErrorPanel'
import { RefreshFailedNotice, RemoteNotice } from '@/renderer/components/blocks/RemoteBoundary'
import { LoadingRegion } from '@/renderer/components/blocks/skeletons'
import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { Kbd } from '@/renderer/components/ui/kbd'
import { SidebarMenu } from '@/renderer/components/ui/sidebar'
import { Skeleton } from '@/renderer/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/renderer/components/ui/tooltip'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { useTick } from '@/renderer/platform/hooks/use-tick'
import { remoteData } from '@/renderer/platform/lib/remote.js'
import { cn } from '@/renderer/platform/lib/utils'
import { displayShortcutForAction } from '@/renderer/platform/shortcuts'

import { useWorkspaceConnections } from '../connections/connection-hooks.js'
import {
  resolveSidebarTaskSelection,
  sidebarTaskPresentation,
  type TaskSectionId,
} from '../delegation/sidebar-delegation.js'
import { useWorkspaceProjects, type WorkspaceRequest, type WorkspaceResult } from '../hooks.js'
import { useSelectedWorkspaceProject } from '../navigation/use-workspace-navigation.js'
import { nextSidebarPages, nextTaskCursorToRequest, SIDEBAR_TASK_PAGE_SIZE } from '../sidebar/sidebar-task-pages.js'
import {
  READY_SECTION_ID,
  sectionFetchesMore,
  sidebarRowLimit,
  sidebarRowsWithin,
  sidebarTaskSections,
} from '../sidebar/sidebar-task-sections.js'
import { SidebarTaskGroup } from '../sidebar/SidebarTaskGroup.js'
import { SidebarTaskListControls } from '../sidebar/SidebarTaskListControls.js'
import { SidebarTaskPageRefresh } from '../sidebar/SidebarTaskPageRefresh.js'
import { SidebarTaskRow } from '../sidebar/SidebarTaskRow.js'
import { useExpandedTaskSections } from '../sidebar/use-expanded-task-sections.js'
import { useSidebarModels } from '../sidebar/use-sidebar-models.js'
import { useSidebarSelectedRow } from '../sidebar/use-sidebar-selected-row.js'
import { useSidebarTaskPages } from '../sidebar/use-sidebar-task-pages.js'
import { hasNoUserProjects } from './project-list-state.js'
import { appendUniquePage } from './project-ui.js'
import { useWorkspaceProjectDialog } from './use-project-dialog.js'

const NO_PROJECT_LABEL = 'No project'
const FIRST_PROJECT_PAGE: WorkspaceRequest<'workspace:listProjects'> = { options: { limit: SIDEBAR_TASK_PAGE_SIZE } }
const FIRST_TASK_CURSORS: ReadonlyArray<string | null> = [null]

export interface WorkspaceProjectsProps {
  selectedProjectId: ProjectId | null
  selectedTaskId: TaskId | null
  onSelectProject: (projectId: ProjectId | null) => void
  onSelectTask: (taskId: TaskId | null) => void
  onNewChat?: (projectId: ProjectId | null) => void
  pages?: ReactNode
}

function withRequestedTaskCursor(
  current: Readonly<Record<string, ReadonlyArray<string | null>>>,
  projectId: ProjectId,
  cursor: TaskId,
): Readonly<Record<string, ReadonlyArray<string | null>>> {
  const requested = current[projectId] ?? FIRST_TASK_CURSORS
  return requested.includes(cursor) ? current : { ...current, [projectId]: [...requested, cursor] }
}

function projectLabel(project: WorkspaceProjectReadPage['items'][number] | undefined): string {
  return !project || project.isScratch === true ? NO_PROJECT_LABEL : project.name
}

export function WorkspaceProjects({
  selectedProjectId,
  selectedTaskId,
  onSelectProject,
  onSelectTask,
  onNewChat,
  pages,
}: WorkspaceProjectsProps) {
  const [projectRequest, setProjectRequest] = useState(FIRST_PROJECT_PAGE)
  const projectsQuery = useWorkspaceProjects(projectRequest)
  const [projects, setProjects] = useState<WorkspaceProjectReadPage['items']>([])
  const [mergedProjectPage, setMergedProjectPage] = useState<WorkspaceProjectReadPage | null>(null)
  // A remembered Project that no longer loads counts as no selection: its chats are not paged or revealed.
  const { projectId: activeProjectId, query: selectedProjectQuery } = useSelectedWorkspaceProject(selectedProjectId)
  const [mergedRestoredProject, setMergedRestoredProject] = useState<
    WorkspaceResult<'workspace:getProject'>['project'] | null
  >(null)
  const [taskCursors, setTaskCursors] = useState<Readonly<Record<string, ReadonlyArray<string | null>>>>({})
  const cursorsFor = useCallback((projectId: ProjectId) => taskCursors[projectId] ?? FIRST_TASK_CURSORS, [taskCursors])
  const taskPages = useMemo(
    () => projects.flatMap(project => cursorsFor(project.id).map(afterId => ({ projectId: project.id, afterId }))),
    [cursorsFor, projects],
  )
  const { loadedTasks, taskErrors } = useSidebarTaskPages(taskPages)
  const [moreSteps, setMoreSteps] = useState<Readonly<Partial<Record<TaskSectionId, number>>>>({})
  /** The list waiting for unloaded chats, and its length when it asked. A null section takes any chat. */
  const [fetchingFor, setFetchingFor] = useState<{
    readonly section: TaskSectionId | null
    readonly loaded: number
  } | null>(null)
  const nowMs = useTick(60_000)
  const [search, setSearch] = useState('')
  const projectDialog = useWorkspaceProjectDialog()
  const addProjectShortcut = displayShortcutForAction('addProject')
  const { delegatedParentId, rowTaskId } = useSidebarSelectedRow(activeProjectId, selectedTaskId)
  const connectionsQuery = useWorkspaceConnections()
  const connectionsData = remoteData(connectionsQuery)
  const connectionsById = useMemo(
    () => new Map((connectionsData?.items ?? []).map(connection => [connection.connectionId, connection])),
    [connectionsData?.items],
  )
  const projectPage = remoteData(projectsQuery)
  const catalogConnectionIds = useMemo(() => {
    const ids = new Set<string>()
    for (const group of Object.values(loadedTasks)) {
      for (const task of group.items) {
        const id = task.runtime.latestRun?.connectionId
        if (id && connectionsById.has(id)) ids.add(id)
      }
    }
    return [...ids].sort()
  }, [connectionsById, loadedTasks])
  const modelsByConnection = useSidebarModels(catalogConnectionIds)

  // Each page that becomes ready, and each restored selection, is merged once during render. Tracking the absent value
  // too lets a page that turns ready again merge again.
  const readyProjectPage = projectsQuery._tag !== 'Loading' ? (projectPage ?? null) : null
  if (readyProjectPage !== mergedProjectPage) {
    setMergedProjectPage(readyProjectPage)
    if (readyProjectPage) setProjects(previous => appendUniquePage(previous, readyProjectPage.items))
  }
  const restoredProject = remoteData(selectedProjectQuery)?.project ?? null
  if (restoredProject !== mergedRestoredProject) {
    setMergedRestoredProject(restoredProject)
    if (restoredProject)
      setProjects(previous => {
        const existing = previous.find(project => project.id === restoredProject.id)
        return appendUniquePage(previous, [
          {
            ...restoredProject,
            runtime: existing?.runtime ?? { attentionCount: 0, workingCount: 0 },
          },
        ])
      })
  }

  const projectsById = useMemo(() => new Map(projects.map(project => [project.id, project])), [projects])

  const showNoProjects = hasNoUserProjects(projects, Boolean(projectPage?.nextAfterId))
  const searchTerm = search.trim().toLocaleLowerCase()
  const searching = searchTerm.length > 0
  const allTasks = useMemo(
    () => projects.flatMap(project => loadedTasks[project.id]?.items ?? []),
    [loadedTasks, projects],
  )
  const selectedProjectTasks = activeProjectId ? (loadedTasks[activeProjectId]?.items ?? []) : []
  const activeTaskId = resolveSidebarTaskSelection(selectedTaskId, delegatedParentId, selectedProjectTasks)
  const activeTask = selectedProjectTasks.find(task => task.id === activeTaskId)
  const revealSection = delegatedParentId && activeTask ? sidebarTaskPresentation(activeTask).section : undefined
  const selectedProjectGroup = activeProjectId ? loadedTasks[activeProjectId] : undefined
  const selectedRowCursor =
    rowTaskId && activeProjectId && !activeTask
      ? nextTaskCursorToRequest(selectedProjectGroup, cursorsFor(activeProjectId))
      : null

  // The selected chat, or a Delegated Task's parent, may sit on a later page, so keep paging until it is listed.
  // Requesting the cursor makes nextTaskCursorToRequest return null, which ends the render-time update.
  if (activeProjectId && selectedRowCursor)
    setTaskCursors(current => withRequestedTaskCursor(current, activeProjectId, selectedRowCursor))

  const { isExpanded, toggle: toggleSection } = useExpandedTaskSections(revealSection, selectedTaskId)

  const newChat = () => {
    onSelectProject(null)
    onSelectTask(null)
    onNewChat?.(null)
  }

  const selectTask = (taskId: TaskId, projectId: ProjectId) => {
    onSelectProject(projectId)
    onSelectTask(taskId)
  }

  const visibleTasks = searching
    ? allTasks.filter(
        task =>
          (delegatedParentId && task.id === activeTaskId) ||
          task.title.toLocaleLowerCase().includes(searchTerm) ||
          projectLabel(projectsById.get(task.projectId)).toLocaleLowerCase().includes(searchTerm),
      )
    : allTasks
  const sections = sidebarTaskSections(visibleTasks)

  const failedProjectIds = new Set(taskErrors.map(failure => failure.projectId))
  const tasksStillLoading = projects.some(
    project => loadedTasks[project.id] === undefined && !failedProjectIds.has(project.id),
  )
  const taskError = taskErrors[0]?.error ?? null
  const nextPages = nextSidebarPages({
    projectIds: projects.map(project => project.id),
    loadedTasks,
    requestedCursors: cursorsFor,
    failedProjectIds,
    projectsLoading: projectsQuery._tag === 'Loading' || readyProjectPage !== mergedProjectPage,
    projectsAfterId: projectPage?.nextAfterId ?? null,
  })
  const canFetchMore = nextPages._tag === 'Available' || fetchingFor !== null

  const loadedCount = (sectionId: TaskSectionId | null) =>
    sectionId === null ? visibleTasks.length : (sections.find(section => section.id === sectionId)?.tasks.length ?? 0)

  // A page may hold no chat of the list that asked for more: keep paging until that list grows or nothing is left.
  // Requesting a page turns nextPages to Loading, which ends the render-time update.
  if (fetchingFor) {
    if (nextPages._tag === 'Exhausted' || loadedCount(fetchingFor.section) > fetchingFor.loaded) setFetchingFor(null)
    else if (nextPages._tag === 'Available') {
      const { tasks, projectsAfterId } = nextPages
      setTaskCursors(current =>
        tasks.reduce((cursors, page) => withRequestedTaskCursor(cursors, page.projectId, page.afterId), current),
      )
      if (projectsAfterId) setProjectRequest({ options: { afterId: projectsAfterId, limit: SIDEBAR_TASK_PAGE_SIZE } })
    }
  }

  const fetchMore = (section: TaskSectionId | null) => setFetchingFor({ section, loaded: loadedCount(section) })
  const showMore = (sectionId: TaskSectionId, hiddenCount: number) => {
    setMoreSteps(current => ({ ...current, [sectionId]: (current[sectionId] ?? 0) + 1 }))
    if (hiddenCount === 0) fetchMore(sectionId)
  }
  const showLess = (sectionId: TaskSectionId) => {
    setMoreSteps(current => ({ ...current, [sectionId]: 0 }))
    setFetchingFor(null)
  }
  const changeSearch = (value: string) => {
    setSearch(value)
    setFetchingFor(null)
  }

  const initialLoading =
    (projectsQuery._tag === 'Loading' && projects.length === 0) || (allTasks.length === 0 && tasksStillLoading)

  return (
    <section aria-label="Chats" className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-1.5 px-2 pb-2">
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden="true"
            className="text-sidebar-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
          />
          <Input
            type="search"
            aria-label="Search loaded chats"
            placeholder="Search"
            value={search}
            onChange={event => changeSearch(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape' && search) {
                event.preventDefault()
                changeSearch('')
              }
            }}
            className="bg-sidebar-accent/50 focus-visible:border-sidebar-border focus-visible:bg-sidebar h-8 rounded-md border-transparent pr-8 pl-8 text-xs shadow-none"
          />
          {search && (
            <TextTooltip
              label="Clear search"
              trigger={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Clear search"
                  className="absolute top-1/2 right-1 -translate-y-1/2"
                  onClick={() => changeSearch('')}
                >
                  <X className="size-3.5" />
                </Button>
              }
            />
          )}
        </div>
        <TextTooltip
          label="New chat"
          trigger={
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="New chat"
              disabled={!onNewChat}
              onClick={newChat}
            >
              <SquarePen className="size-4" />
            </Button>
          }
        />
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="Add project"
                onClick={projectDialog.open}
              >
                <FolderPlus className="size-4" />
              </Button>
            }
          />
          <TooltipContent>
            Add project
            {addProjectShortcut && <Kbd>{addProjectShortcut}</Kbd>}
          </TooltipContent>
        </Tooltip>
      </header>
      {pages != null && <SidebarMenu className="mb-2 px-2">{pages}</SidebarMenu>}

      {searching && (
        <p role="status" className="text-sidebar-muted-foreground px-3 pb-2 text-[10px]">
          Search covers loaded chats and Project names only. Show more to search older chats.
        </p>
      )}
      <RemoteNotice remote={projectsQuery} stale={projects.length > 0} />

      {taskPages.map(page => (
        <SidebarTaskPageRefresh
          key={`${page.projectId}:${page.afterId ?? 'first'}`}
          projectId={page.projectId}
          afterId={page.afterId}
        />
      ))}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {taskError !== null &&
          (allTasks.length > 0 ? <RefreshFailedNotice message={taskError} /> : <ErrorPanel message={taskError} />)}
        {initialLoading ? (
          <LoadingRegion label="Loading chats…" className="px-2 py-3">
            <ChatRowsSkeleton rows={4} />
          </LoadingRegion>
        ) : (
          sections.length > 0 && (
            <div aria-label="Chats by status" className="space-y-1">
              {sections.map(section => {
                const isReady = section.id === READY_SECTION_ID
                const fetchesMore = canFetchMore && sectionFetchesMore(section.id)
                const expanded = isReady || searching || isExpanded(section.id)
                const steps = moreSteps[section.id] ?? 0
                const limit = expanded ? sidebarRowLimit(steps, searching) : 0
                const rows = sidebarRowsWithin(section.tasks, limit, activeTaskId)
                const hiddenCount = section.tasks.length - rows.length
                const list = (
                  <>
                    {rows.length > 0 && (
                      <ul className="space-y-0.5">
                        {rows.map(task => (
                          <SidebarTaskRow
                            key={task.id}
                            task={task}
                            projectLabel={projectLabel(projectsById.get(task.projectId))}
                            scratch={projectLabel(projectsById.get(task.projectId)) === NO_PROJECT_LABEL}
                            selected={task.id === activeTaskId}
                            revealForTaskId={
                              expanded && delegatedParentId && task.id === activeTaskId ? selectedTaskId : null
                            }
                            sectionLabel={section.label}
                            nowMs={nowMs}
                            connectionsById={connectionsById}
                            modelsByConnection={modelsByConnection}
                            onSelectTask={selectTask}
                          />
                        ))}
                      </ul>
                    )}
                    {expanded && (
                      <SidebarTaskListControls
                        label={section.label}
                        canShowMore={hiddenCount > 0 || fetchesMore}
                        canShowLess={steps > 0 && section.tasks.length > sidebarRowLimit(0, searching)}
                        loading={fetchingFor?.section === section.id}
                        onShowMore={() => showMore(section.id, hiddenCount)}
                        onShowLess={() => showLess(section.id)}
                      />
                    )}
                  </>
                )
                return isReady ? (
                  <section key={section.id} aria-label={`${section.label}, ${section.tasks.length} loaded`}>
                    {list}
                  </section>
                ) : (
                  <SidebarTaskGroup
                    key={section.id}
                    label={section.label}
                    count={section.tasks.length}
                    countIsPartial={fetchesMore}
                    urgent={section.id === 'attention'}
                    expanded={expanded}
                    locked={searching}
                    onToggle={() => toggleSection(section.id)}
                  >
                    {list}
                  </SidebarTaskGroup>
                )
              })}
            </div>
          )
        )}

        {!searching && projectsQuery._tag !== 'Loading' && showNoProjects && (
          <div className="flex flex-col items-start gap-2 px-2 py-3">
            <p className="text-sidebar-muted-foreground text-xs">No projects yet</p>
            <Button type="button" variant="outline" size="sm" onClick={projectDialog.open}>
              Add project
              {addProjectShortcut && <Kbd>{addProjectShortcut}</Kbd>}
            </Button>
          </div>
        )}

        {!searching && !initialLoading && !showNoProjects && allTasks.length === 0 && !taskError && (
          <p className="text-sidebar-muted-foreground px-2 py-3 text-xs">No chats yet</p>
        )}

        {searching && visibleTasks.length === 0 && !tasksStillLoading && (
          <p className="text-sidebar-muted-foreground px-2 py-3 text-xs" role="status">
            No loaded chats match Search.
          </p>
        )}

        {canFetchMore && loadedCount(READY_SECTION_ID) === 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="my-1 h-7 w-full justify-start text-xs"
            disabled={fetchingFor !== null}
            onClick={() => fetchMore(null)}
          >
            <MessageCircle className="size-3.5" />
            {fetchingFor ? 'Loading…' : 'Load more chats'}
          </Button>
        )}
      </div>
    </section>
  )
}

/** Matches the layout of the chat cards. */
function ChatRowsSkeleton({ rows, className }: { rows: number; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-3', className)}>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="flex items-start gap-2">
          <Skeleton className="size-4 shrink-0 rounded-sm" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className={cn('h-3', row % 2 === 0 ? 'w-4/5' : 'w-3/5')} />
            <Skeleton className="h-2.5 w-2/5" />
          </div>
        </div>
      ))}
    </div>
  )
}
