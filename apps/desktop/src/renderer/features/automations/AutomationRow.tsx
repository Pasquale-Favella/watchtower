import { timingInWords } from '@watchtower/shared/schedule-words'
import type { AutomationView } from '@watchtower/shared/schemas/automation'
import { Clock, Ellipsis, History, MessageSquare, Pencil, Play, Trash2 } from 'lucide-react'
import { useState } from 'react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/renderer/components/ui/alert-dialog'
import { Button } from '@/renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'
import { Switch } from '@/renderer/components/ui/switch'
import { ProjectLabel } from '@/renderer/features/workspace/public-ui'
import { cn } from '@/renderer/platform/lib/utils'

import { lastRunText, nextRunText } from './automation-status.js'
import { AutomationHistoryDialog } from './AutomationHistoryDialog.js'
import { useAutomationActions, useOpenAutomationChat } from './automations-hooks.js'
import { RunResultText } from './RunResultText.js'

export function AutomationRow({
  automation,
  now,
  onEdit,
}: {
  readonly automation: AutomationView
  readonly now: number
  readonly onEdit: () => void
}) {
  const { setEnabled, runNow, starting, remove } = useAutomationActions()
  const openChat = useOpenAutomationChat()
  const [dialog, setDialog] = useState<'history' | 'delete' | null>(null)
  const { id, name, enabled, projectId, timing, lastChat, lastRun } = automation
  const close = () => setDialog(null)
  /** A single start that already came has nothing to switch on again. */
  const done = timing._tag === 'once' && timing.at <= now
  return (
    <li className="@container flex items-center gap-3 px-4 py-3">
      <Switch
        size="sm"
        checked={enabled}
        disabled={done}
        aria-label={`Run ${name} on schedule`}
        onCheckedChange={checked => void setEnabled(id, checked)}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1 @lg:flex-row @lg:items-center @lg:gap-4">
        <div className={cn('min-w-0 flex-1', !enabled && 'opacity-60')}>
          <p className="truncate text-sm font-medium" title={name}>
            {name}
          </p>
          <div className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
            <ProjectLabel projectId={projectId} />
            <span className="inline-flex min-w-0 items-start gap-1.5">
              <Clock aria-hidden className="mt-0.5 size-3 shrink-0" />
              {timingInWords(timing)}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-x-3 text-xs @lg:max-w-60 @lg:flex-col @lg:items-end">
          <span className="tabular-nums">{nextRunText(automation, now)}</span>
          <RunResultText result={lastRunText(automation, now)} className="@lg:text-right" />
        </div>
      </div>
      <Button
        variant="outline"
        size="sm"
        disabled={starting || lastRun?.status === 'queued'}
        aria-label={`Run ${name} now`}
        onClick={() => void runNow(id)}
      >
        <Play />
        <span className="hidden @md:inline">Run now</span>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`More for ${name}`} />}>
          <Ellipsis />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={onEdit}>
            <Pencil />
            Edit
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!lastChat} onClick={() => lastChat && openChat(lastChat)}>
            <MessageSquare />
            Open last chat
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setDialog('history')}>
            <History />
            History
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setDialog('delete')}>
            <Trash2 />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AutomationHistoryDialog open={dialog === 'history'} automation={automation} now={now} onClose={close} />
      <AlertDialog open={dialog === 'delete'} onOpenChange={open => !open && close()}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this automation?</AlertDialogTitle>
            <AlertDialogDescription>
              “{name}” stops running and its history goes away. The chats it opened stay.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                close()
                void remove(id)
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  )
}
