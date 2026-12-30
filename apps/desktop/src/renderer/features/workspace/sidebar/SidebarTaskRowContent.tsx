import { GitBranch } from 'lucide-react'

import { WatchtowerMascot } from '@/renderer/components/mascot/WatchtowerMascot.js'
import { HarnessIcon } from '@/renderer/features/harnesses/public.js'
import { cn } from '@/renderer/platform/lib/utils'

import type { SidebarTaskMood } from '../delegation/sidebar-delegation.js'
import { ProjectAvatar } from '../projects/ProjectAvatar.js'

export type SidebarTaskTone = 'amber' | 'indigo' | 'blue'

const SIDEBAR_TONE_CLASSES: Record<SidebarTaskTone, string> = {
  amber: 'text-amber-600 dark:text-amber-400',
  indigo: 'text-indigo-600 dark:text-indigo-400',
  blue: 'text-blue-600 dark:text-blue-400',
}

/** Gives way to the row's hover/focus actions, which touch reaches by holding the row. */
const STATUS_SLOT_CLASS =
  'flex shrink-0 items-center gap-1 text-xs tabular-nums group-hover/task:hidden group-has-[:focus-visible]/task:hidden pointer-coarse:flex'

/** Keeps the text clear of the visible actions, so it truncates instead of sliding underneath. */
const ACTIONS_CLEARANCE_CLASS = 'group-hover/task:pr-14 group-has-[:focus-visible]/task:pr-14 pointer-coarse:pr-0'

/** One line has little room: what waits for the user is named, running work is told by the mascot alone. */
const SLIM_STATUS_LABELS: Partial<Record<SidebarTaskMood, string>> = {
  approval: 'Approval',
  question: 'Question',
  alert: 'Check',
}

interface SidebarTaskRowContentProps {
  readonly slim: boolean
  readonly title: string
  readonly projectId: string | null
  readonly projectName: string
  /** Live states only: shown in place of the elapsed time. */
  readonly mood: SidebarTaskMood | null
  readonly tone: SidebarTaskTone | null
  readonly statusLabel: string | null
  readonly elapsedTime: string
  readonly harnessKind: string | null
  readonly modelName: string | null
  readonly branch: string | null
  readonly activeDelegates: number
}

function StatusSlot({
  slim = false,
  mood,
  tone,
  statusLabel,
  elapsedTime,
}: Pick<SidebarTaskRowContentProps, 'mood' | 'tone' | 'statusLabel' | 'elapsedTime'> & { readonly slim?: boolean }) {
  if (mood && tone && statusLabel) {
    const text = slim ? SLIM_STATUS_LABELS[mood] : statusLabel
    return (
      <span aria-hidden="true" className={cn(STATUS_SLOT_CLASS, 'max-w-[60%] font-medium', SIDEBAR_TONE_CLASSES[tone])}>
        <WatchtowerMascot mood={mood} className="size-4 shrink-0" />
        {text && <span className="truncate">{text}</span>}
      </span>
    )
  }
  return (
    <span aria-hidden="true" className={cn(STATUS_SLOT_CLASS, 'text-sidebar-muted-foreground')}>
      {elapsedTime}
    </span>
  )
}

export function SidebarTaskRowContent({
  slim,
  title,
  projectId,
  projectName,
  mood,
  tone,
  statusLabel,
  elapsedTime,
  harnessKind,
  modelName,
  branch,
  activeDelegates,
}: SidebarTaskRowContentProps) {
  if (slim)
    return (
      <span className={cn('flex h-5 min-w-0 items-center gap-2', ACTIONS_CLEARANCE_CLASS)}>
        <ProjectAvatar
          projectId={projectId}
          name={projectName}
          className="opacity-60 grayscale transition group-hover/task:opacity-100 group-hover/task:grayscale-0"
        />
        <span className="min-w-0 flex-1 truncate text-[13px]">{title}</span>
        <StatusSlot slim mood={mood} tone={tone} statusLabel={statusLabel} elapsedTime={elapsedTime} />
      </span>
    )

  const hasMeta = Boolean(branch || harnessKind || activeDelegates > 0)
  return (
    <>
      <span className={cn('flex h-5 min-w-0 items-center gap-1.5', ACTIONS_CLEARANCE_CLASS)}>
        <ProjectAvatar projectId={projectId} name={projectName} />
        <span className="text-sidebar-muted-foreground min-w-0 flex-1 truncate text-xs">{projectName}</span>
        <StatusSlot mood={mood} tone={tone} statusLabel={statusLabel} elapsedTime={elapsedTime} />
      </span>
      <span className="mt-0.5 block min-w-0 truncate text-[13px] font-medium">{title}</span>
      {hasMeta && (
        <span className="text-sidebar-muted-foreground mt-0.5 flex h-4 min-w-0 items-center gap-1.5 text-xs">
          {branch && (
            <span className="flex min-w-0 items-center gap-1">
              <GitBranch className="size-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{branch}</span>
            </span>
          )}
          {activeDelegates > 0 && (
            <span className="bg-sidebar-accent text-sidebar-accent-foreground shrink-0 rounded px-1 tabular-nums">
              {activeDelegates} delegated
            </span>
          )}
          {harnessKind && (
            <span className="ml-auto flex max-w-[60%] min-w-0 shrink-0 items-center gap-1">
              <HarnessIcon kind={harnessKind} className="size-3 shrink-0" />
              {modelName && <span className="truncate">{modelName}</span>}
            </span>
          )}
        </span>
      )}
    </>
  )
}
