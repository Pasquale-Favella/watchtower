import type { OrbChat } from '@watchtower/shared/schemas/orb-chats'
import type { ReactNode } from 'react'

import { ProjectAvatar } from '@/renderer/components/blocks/ProjectAvatar'
import { Button } from '@/renderer/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/renderer/components/ui/tooltip'
import { cn } from '@/renderer/platform/lib/utils'

/** Fixed height: the skeleton and its value measure the same, so arriving data never shifts the layout. */
export function Slot({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('flex items-center', className)}>{children}</div>
}

export function IconAction({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            onClick={onClick}
            disabled={disabled}
            className="text-muted-foreground"
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  )
}

export function ChatProject({ chat: { projectId, projectName } }: { readonly chat: OrbChat }) {
  return <ProjectAvatar projectId={projectName === null ? null : projectId} name={projectName ?? 'No project'} />
}

export function Empty() {
  return <span className="text-muted-foreground font-mono text-[16px]">—</span>
}
