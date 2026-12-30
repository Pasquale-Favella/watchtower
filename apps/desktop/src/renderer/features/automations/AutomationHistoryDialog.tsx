import type { AutomationView } from '@watchtower/shared/schemas/automation'

import { RemoteBoundary } from '@/renderer/components/blocks/RemoteBoundary'
import { Button } from '@/renderer/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/renderer/components/ui/dialog'

import { nearTime, runResult } from './automation-status.js'
import { useAutomationRuns, useOpenAutomationChat } from './automations-hooks.js'
import { RunResultText } from './RunResultText.js'

interface HistoryProps {
  readonly automation: AutomationView
  readonly now: number
}

export function AutomationHistoryDialog({
  open,
  onClose,
  ...history
}: HistoryProps & { readonly open: boolean; readonly onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={next => !next && onClose()}>
      <DialogContent className="max-h-[min(32rem,calc(100%-4rem))] grid-rows-[auto_minmax(0,1fr)] sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="pr-8 leading-snug">{history.automation.name}</DialogTitle>
          <DialogDescription>Its latest runs, newest first.</DialogDescription>
        </DialogHeader>
        <History {...history} />
      </DialogContent>
    </Dialog>
  )
}

function History({ automation, now }: HistoryProps) {
  const runs = useAutomationRuns(automation.id)
  const openChat = useOpenAutomationChat()
  return (
    <RemoteBoundary remote={runs} loadingLabel="Loading history…">
      {items =>
        items.length === 0 ? (
          <p className="text-muted-foreground py-4 text-center text-sm">It hasn&apos;t run yet.</p>
        ) : (
          <ul className="-mx-1 divide-y overflow-y-auto px-1">
            {items.map(({ chat, ...run }) => (
              <li key={run.id} className="flex min-h-10 items-center gap-3 py-1.5">
                <span className="text-muted-foreground w-28 shrink-0 text-xs tabular-nums">
                  {nearTime(Date.parse(run.createdAt), now)}
                </span>
                <RunResultText result={runResult(run)} className="min-w-0 flex-1" />
                {chat && (
                  <Button
                    variant="ghost"
                    size="xs"
                    className="max-w-40"
                    title={chat.title}
                    aria-label={`Open chat: ${chat.title}`}
                    onClick={() => openChat(chat)}
                  >
                    Open chat
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )
      }
    </RemoteBoundary>
  )
}
