import { ChevronRight, Folder } from 'lucide-react'
import type * as React from 'react'

import { PopoverTrigger } from '@/renderer/components/ui/popover'
import { SidebarTrigger } from '@/renderer/components/ui/sidebar'
import { Toggle } from '@/renderer/components/ui/toggle'
import { TextTooltip, Tooltip, TooltipContent, TooltipTrigger } from '@/renderer/components/ui/tooltip'
import { cn } from '@/renderer/platform/lib/utils'

/**
 * The chat column's header bar. Compose it from a `ChatHeaderBreadcrumb` (`ChatHeaderProject`, an optional
 * `ChatHeaderParentTask`, `ChatHeaderTitle`) and `ChatHeaderToggles` holding one `ChatHeaderToggle` per panel.
 */
function ChatHeader({ className, children, ...props }: React.ComponentProps<'header'>) {
  return (
    <header
      data-slot="chat-header"
      aria-label="Chat header"
      className={cn('flex h-12 shrink-0 items-center gap-2 border-b px-3', className)}
      {...props}
    >
      <SidebarTrigger aria-label="Toggle workspace navigation" />
      {children}
    </header>
  )
}

function ChatHeaderBreadcrumb({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="chat-header-breadcrumb"
      className={cn('flex min-w-0 flex-1 items-center gap-2 text-sm', className)}
      {...props}
    />
  )
}

/** The Project crumb and the separator after it. */
function ChatHeaderProject({ children }: { readonly children: React.ReactNode }) {
  return (
    <>
      <Folder aria-hidden="true" className="text-muted-foreground hidden size-3.5 shrink-0 sm:block" />
      <div data-slot="chat-header-project" className="text-muted-foreground max-w-[40%] min-w-0 truncate">
        {children}
      </div>
      <span aria-hidden="true" className="text-muted-foreground/50">
        /
      </span>
    </>
  )
}

/** A crumb that opens the Task this chat was delegated from. */
function ChatHeaderParentTask({ title, onOpen }: { readonly title: string; readonly onOpen: () => void }) {
  const label = `Open parent task: ${title}`
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-slot="chat-header-parent-task"
              className="text-muted-foreground hover:text-foreground focus-visible:ring-ring max-w-[30%] min-w-0 truncate rounded-sm focus-visible:ring-2"
              aria-label={label}
              onClick={onOpen}
            />
          }
        >
          {title}
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <ChevronRight aria-hidden className="text-muted-foreground/50 size-3 shrink-0" />
    </>
  )
}

function ChatHeaderTitle({ children }: { readonly children: string }) {
  return (
    <TextTooltip
      label={children}
      trigger={
        <h1 data-slot="chat-header-title" className="min-w-0 truncate font-medium">
          {children}
        </h1>
      }
    />
  )
}

function ChatHeaderToggles({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div data-slot="chat-header-toggles" className={cn('flex shrink-0 items-center gap-0.5', className)} {...props} />
  )
}

/**
 * An icon toggle for one of the chat's panels; the tooltip shows its label and `hint`. Without `onToggle` it is
 * disabled. With `popover` it opens the surrounding `Popover` instead of calling `onToggle`; `controls` names
 * the panel it shows, which also exposes the pressed state as expanded.
 */
function ChatHeaderToggle({
  label,
  hint,
  pressed,
  onToggle,
  popover = false,
  controls,
  tooltipSide,
  children,
}: {
  readonly label: string
  readonly hint?: string | undefined
  readonly pressed: boolean
  readonly onToggle: (() => void) | undefined
  readonly popover?: boolean
  readonly controls?: string
  readonly tooltipSide?: React.ComponentProps<typeof TooltipContent>['side']
  readonly children: React.ReactNode
}) {
  const toggle = (
    <Toggle
      data-slot="chat-header-toggle"
      size="sm"
      aria-label={label}
      aria-expanded={controls ? pressed : undefined}
      aria-controls={controls}
      pressed={pressed}
      disabled={!onToggle}
      onPressedChange={popover ? undefined : () => onToggle?.()}
      className="text-muted-foreground data-pressed:bg-primary/10 data-pressed:text-primary dark:hover:bg-muted/50 relative size-7 px-0 select-none [&_svg:not([class*='size-'])]:size-4"
    >
      {children}
    </Toggle>
  )
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>
        {popover ? <PopoverTrigger render={toggle} /> : toggle}
      </TooltipTrigger>
      <TooltipContent side={tooltipSide}>
        {label}
        {hint && <span className="text-muted-foreground ml-2">{hint}</span>}
      </TooltipContent>
    </Tooltip>
  )
}

/** A count badge on a `ChatHeaderToggle`; hidden at zero. */
function ChatHeaderToggleBadge({ count }: { readonly count: number }) {
  if (count <= 0) return null
  return (
    <span
      data-slot="chat-header-toggle-badge"
      className="bg-primary text-primary-foreground absolute -top-0.5 -right-0.5 min-w-4 rounded-full px-1 text-[9px] leading-4"
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}

export {
  ChatHeader,
  ChatHeaderBreadcrumb,
  ChatHeaderParentTask,
  ChatHeaderProject,
  ChatHeaderTitle,
  ChatHeaderToggle,
  ChatHeaderToggleBadge,
  ChatHeaderToggles,
}
