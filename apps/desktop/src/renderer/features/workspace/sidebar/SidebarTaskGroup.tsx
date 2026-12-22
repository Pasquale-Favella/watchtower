import { ChevronDown, ChevronRight, CircleAlert } from 'lucide-react'
import type { ReactNode } from 'react'

import { cn } from '@/renderer/platform/lib/utils'

export function SidebarTaskGroup({
  label,
  count,
  countIsPartial,
  urgent,
  expanded,
  locked,
  onToggle,
  children,
}: {
  readonly label: string
  readonly count: number
  /** Chats that are not loaded yet may belong to this group. */
  readonly countIsPartial: boolean
  readonly urgent: boolean
  readonly expanded: boolean
  readonly locked: boolean
  readonly onToggle: () => void
  readonly children: ReactNode
}) {
  const Chevron = expanded ? ChevronDown : ChevronRight
  return (
    <section aria-label={`${label}, ${count} loaded`} data-slot="sidebar-task-group">
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label}, ${count} loaded`}
        onClick={onToggle}
        disabled={locked}
        className={cn(
          'focus-visible:ring-ring flex h-7 w-full items-center gap-1.5 rounded px-1 text-left text-[10px] font-semibold tracking-wide uppercase outline-none focus-visible:ring-2 focus-visible:ring-inset',
          urgent
            ? 'text-amber-700 hover:bg-amber-500/10 dark:text-amber-400'
            : 'text-sidebar-muted-foreground hover:text-sidebar-foreground',
        )}
      >
        <Chevron className="size-3 shrink-0" />
        {urgent && <CircleAlert aria-hidden="true" className="size-3.5 shrink-0" />}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className={cn('tabular-nums', urgent && 'rounded-full bg-amber-500/15 px-1.5 py-0.5')}>
          {count}
          {countIsPartial && '+'}
        </span>
      </button>
      {children}
    </section>
  )
}
