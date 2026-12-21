import { CHAT_DRAG_TYPE, chatDragData, chatLinkToken } from '@watchtower/shared/chat-links'
import type { ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import { differenceInMinutes } from 'date-fns'
import { Archive, ArchiveRestore, Pencil } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/renderer/components/ui/button'
import { ContextMenu, ContextMenuTrigger } from '@/renderer/components/ui/context-menu'
import { Input } from '@/renderer/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/renderer/components/ui/tooltip'
import { HarnessIcon } from '@/renderer/features/harnesses/public.js'
import { openContextMenuFromKeyboard } from '@/renderer/platform/lib/context-menu-keyboard.js'
import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'
import { cn } from '@/renderer/platform/lib/utils'

import type { sidebarTaskPresentation } from '../delegation/sidebar-delegation.js'
import { useRenameTask, useSetTaskArchived } from '../hooks.js'
import { modelDisplayName } from '../model-picker/catalog.js'
import { taskActivityAt } from '../projects/project-ui.js'
import { ProjectAvatar } from '../projects/ProjectAvatar.js'
import {
  SIDEBAR_TASK_COPY_NOTICE,
  sidebarTaskArchiveBlock,
  sidebarTaskArchiveBlockMessage,
  type SidebarTaskCopyAction,
  sidebarTaskCopyText,
  sidebarTaskMenu,
  type SidebarTaskMenuAction,
} from './sidebar-task-menu.js'
import type { SidebarTask } from './sidebar-task-pages.js'
import { SidebarTaskMenuContent } from './SidebarTaskMenuContent.js'
import { SidebarTaskRowContent } from './SidebarTaskRowContent.js'
import type { useSidebarModels } from './use-sidebar-models.js'

function taskLifecycleLabel(status: SidebarTask['status']): string {
  switch (status) {
    case 'open':
      return 'Ready'
    case 'inProgress':
      return 'In progress'
    case 'blocked':
      return 'Blocked'
    case 'inReview':
      return 'In review'
    case 'completed':
      return 'Completed'
    case 'archived':
      return 'Archived'
  }
}

function formatTaskUpdatedAt(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function compactElapsedTime(value: string, nowMs: number): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const minutes = Math.max(0, differenceInMinutes(nowMs, date))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`
  return `${Math.floor(minutes / 1440)}d`
}

/** One chat card in the workspace sidebar: Project avatar and status, title, then run details. */
export function SidebarTaskRow({
  task,
  projectLabel,
  scratch,
  selected,
  revealForTaskId,
  presentation,
  sectionLabel,
  nowMs,
  connectionsById,
  modelsByConnection,
  onSelectTask,
}: {
  readonly task: SidebarTask
  readonly projectLabel: string
  /** The chat belongs to no Project (it lives in a scratch Project). */
  readonly scratch: boolean
  readonly selected: boolean
  readonly revealForTaskId: TaskId | null
  readonly presentation: ReturnType<typeof sidebarTaskPresentation>
  readonly sectionLabel: string
  readonly nowMs: number
  readonly connectionsById: ReadonlyMap<string, { readonly label: string; readonly harnessKind: string }>
  readonly modelsByConnection: ReturnType<typeof useSidebarModels>
  readonly onSelectTask: (taskId: TaskId, projectId: ProjectId) => void
}) {
  const renameTask = useRenameTask()
  const setTaskArchived = useSetTaskArchived()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(task.title)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  // The rename input exists only while editing, so it takes focus with its text selected as soon as it mounts.
  const attachInput = useCallback((input: HTMLInputElement | null) => {
    inputRef.current = input
    input?.focus()
    input?.select()
  }, [])
  // A row revealed for a Delegated Task scrolls into view when it attaches and whenever the reveal target changes.
  const attachRow = useCallback(
    (row: HTMLLIElement | null) => {
      if (row && revealForTaskId) row.scrollIntoView({ block: 'nearest' })
    },
    [revealForTaskId],
  )
  const committing = useRef(false)
  const settled = useRef(false)
  const latestRun = task.runtime.latestRun
  const modelName = latestRun
    ? modelDisplayName(latestRun.modelId, modelsByConnection.get(latestRun.connectionId ?? '') ?? [])
    : null
  const activityAt = taskActivityAt(task)
  const activityTime = formatTaskUpdatedAt(activityAt)
  const elapsedTime = compactElapsedTime(activityAt, nowMs)
  const connection = latestRun?.connectionId ? connectionsById.get(latestRun.connectionId) : undefined
  const harnessKind = latestRun ? (connection?.harnessKind ?? latestRun.driverId ?? 'unknown') : null
  const activeDelegates = task.runtime.delegatedChildren?.active ?? 0
  const archiveBlock = sidebarTaskArchiveBlock(task.runtime)
  const cannotArchive = archiveBlock !== null
  // Choosing Rename in the menu mounts the rename input, so the closing menu must not move focus back to the row.
  const restoreFocusOnClose = useRef(true)
  const { section, label, tone, mood } = presentation
  const slim = section === 'completed' || section === 'archived'
  let tooltipState = `Task lifecycle · ${taskLifecycleLabel(task.status)}`
  if (label) tooltipState = sectionLabel === label ? label : `${sectionLabel} · ${label}`

  const startRename = () => {
    committing.current = false
    settled.current = false
    setDraft(task.title)
    setError(null)
    setEditing(true)
  }
  const cancelRename = () => {
    settled.current = true
    setDraft(task.title)
    setEditing(false)
  }
  const commitRename = async () => {
    if (settled.current || committing.current) return
    const title = draft.trim()
    if (!title || title === task.title) {
      cancelRename()
      return
    }
    committing.current = true
    settled.current = true
    try {
      await renameTask.execute({ taskId: task.id, title })
      setError(null)
      setEditing(false)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Could not rename chat.'
      setError(message)
      showErrorToast(`workspace:rename:${task.id}`, "Couldn't rename chat", message)
      committing.current = false
      settled.current = false
      inputRef.current?.focus()
    }
  }
  const toggleArchived = async () => {
    if (cannotArchive || setTaskArchived.pending) return
    try {
      await setTaskArchived.execute({ taskId: task.id, archived: task.status !== 'archived' })
      setError(null)
    } catch (cause) {
      showErrorToast(
        `workspace:archive:${task.id}`,
        task.status === 'archived' ? "Couldn't unarchive chat" : "Couldn't archive chat",
        cause instanceof Error ? cause.message : 'Could not update chat archive status.',
      )
    }
  }

  const copy = async (action: SidebarTaskCopyAction) => {
    const text = sidebarTaskCopyText(action, task)
    if (text === null) return
    try {
      await navigator.clipboard.writeText(text)
      toast.success(SIDEBAR_TASK_COPY_NOTICE[action], { id: `workspace:copy-chat:${task.id}` })
    } catch (cause) {
      showErrorToast(
        `workspace:copy-chat:${task.id}`,
        "Couldn't copy to the clipboard",
        cause instanceof Error ? cause.message : 'The clipboard is unavailable.',
      )
    }
  }
  const runMenuAction = (action: SidebarTaskMenuAction) => {
    switch (action) {
      case 'rename':
        restoreFocusOnClose.current = false
        startRename()
        return
      case 'copyLink':
      case 'copyId':
      case 'copyBranch':
        void copy(action)
        return
      case 'archive':
      case 'unarchive':
        void toggleArchived()
        return
    }
  }

  return (
    <li ref={attachRow} className="group/task relative list-none rounded-md">
      <ContextMenu
        disabled={editing}
        onOpenChange={open => {
          if (open) restoreFocusOnClose.current = true
        }}
      >
        <ContextMenuTrigger render={<div data-slot="sidebar-task-row" className="relative flex items-center" />}>
          {editing ? (
            <Input
              ref={attachInput}
              aria-label={`Rename chat ${task.title}`}
              value={draft}
              aria-invalid={error ? true : undefined}
              onChange={event => setDraft(event.target.value)}
              onBlur={() => void commitRename()}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitRename()
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  cancelRename()
                }
              }}
              className="h-7 flex-1 rounded-md px-2.5 text-xs"
            />
          ) : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    draggable
                    onDragStart={event => {
                      // Dropped on a composer, the chat becomes a chat chip; dropped elsewhere, it is a chat link.
                      event.dataTransfer.effectAllowed = 'copy'
                      event.dataTransfer.setData(CHAT_DRAG_TYPE, chatDragData(task.title, { taskId: task.id }))
                      event.dataTransfer.setData('text/plain', chatLinkToken(task.title, { taskId: task.id }).trimEnd())
                    }}
                    onClick={() => onSelectTask(task.id, task.projectId)}
                    onKeyDown={event => {
                      if (openContextMenuFromKeyboard(event)) return
                      if (event.key === 'F2') {
                        event.preventDefault()
                        startRename()
                      }
                    }}
                    aria-current={selected ? 'page' : undefined}
                    aria-label={`${task.title}, ${projectLabel}, ${tooltipState}, last activity ${activityTime}`}
                    className={cn(
                      'focus-visible:ring-ring flex min-w-0 flex-1 flex-col justify-center rounded-md px-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset',
                      slim ? 'h-8' : 'py-2',
                      selected
                        ? 'bg-sidebar-accent text-sidebar-accent-foreground ring-sidebar-border/70 ring-1 ring-inset'
                        : slim
                          ? 'text-sidebar-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground'
                          : 'text-sidebar-foreground/90 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground',
                    )}
                  />
                }
              >
                <SidebarTaskRowContent
                  slim={slim}
                  title={task.title}
                  projectId={scratch ? null : task.projectId}
                  projectName={projectLabel}
                  mood={mood}
                  tone={tone}
                  statusLabel={label}
                  elapsedTime={elapsedTime}
                  harnessKind={harnessKind}
                  modelName={modelName}
                  branch={latestRun?.branch ?? null}
                  activeDelegates={activeDelegates}
                />
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={8} className="max-w-64 flex-col items-start gap-0.5">
                <span className="max-w-full truncate font-medium">{task.title}</span>
                <span className="text-background/75 flex items-center gap-1.5">
                  <ProjectAvatar projectId={scratch ? null : task.projectId} name={projectLabel} className="size-3.5" />
                  {projectLabel}
                </span>
                {harnessKind && (
                  <span className="text-background/75 flex items-center gap-1.5">
                    <HarnessIcon kind={harnessKind} className="size-3.5 shrink-0" />
                    {connection?.label ?? harnessKind}
                  </span>
                )}
                {modelName && <span className="text-background/75">Model: {modelName}</span>}
                {latestRun?.branch && <span className="text-background/75">Branch: {latestRun.branch}</span>}
                {activeDelegates > 0 && (
                  <span className="text-background/75">
                    {activeDelegates} delegated {activeDelegates === 1 ? 'task' : 'tasks'} running
                  </span>
                )}
                <span className="text-background/75">
                  {tooltipState} · Activity {activityTime}
                </span>
              </TooltipContent>
            </Tooltip>
          )}
          {!editing && (
            <div
              className={cn(
                'pointer-events-none absolute right-1 flex h-7 items-center gap-0.5 opacity-0 transition-opacity group-hover/task:pointer-events-auto group-hover/task:opacity-100 group-has-[:focus-visible]/task:pointer-events-auto group-has-[:focus-visible]/task:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100',
                slim ? 'top-1/2 -translate-y-1/2' : 'top-1',
              )}
            >
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`Rename chat ${task.title}`}
                      onClick={startRename}
                      className="size-7"
                    />
                  }
                >
                  <Pencil className="size-3.5" />
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={8}>
                  Rename {task.title}
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`${task.status === 'archived' ? 'Unarchive' : 'Archive'} chat ${task.title}`}
                      aria-disabled={cannotArchive || setTaskArchived.pending}
                      onClick={() => void toggleArchived()}
                      className="size-7"
                    />
                  }
                >
                  {task.status === 'archived' ? (
                    <ArchiveRestore className="size-3.5" />
                  ) : (
                    <Archive className="size-3.5" />
                  )}
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={8}>
                  {archiveBlock
                    ? sidebarTaskArchiveBlockMessage(archiveBlock)
                    : `${task.status === 'archived' ? 'Unarchive' : 'Archive'} chat`}
                </TooltipContent>
              </Tooltip>
            </div>
          )}
        </ContextMenuTrigger>
        <SidebarTaskMenuContent
          label={`Chat actions for ${task.title}`}
          groups={sidebarTaskMenu(task, { archivePending: setTaskArchived.pending })}
          onAction={runMenuAction}
          finalFocus={() => restoreFocusOnClose.current}
        />
      </ContextMenu>
    </li>
  )
}
