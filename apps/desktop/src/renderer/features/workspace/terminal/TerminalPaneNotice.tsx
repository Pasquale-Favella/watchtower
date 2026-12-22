import { CircleAlert, RefreshCw } from 'lucide-react'

import { Button } from '@/renderer/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/renderer/components/ui/empty'

import type { PaneView } from './use-terminal-pane.js'

/** What the pane says about a session that is not streaming. */
function statusLabel(view: PaneView): string {
  switch (view.status) {
    case 'connecting':
      return 'Starting…'
    case 'exited':
      return view.message ?? (view.exitCode === null ? '[process exited]' : `[process exited] code ${view.exitCode}`)
    case 'failed':
      return view.message ?? 'Terminal unavailable.'
    case 'ended':
      return 'Terminal closed.'
    case 'running':
      return ''
  }
}

/**
 * The state of a pane that is not running a shell. It covers the empty grid until the first snapshot arrives; after
 * that it is a strip below the grid, so earlier output stays readable.
 */
export function TerminalPaneNotice(props: {
  readonly view: PaneView
  readonly onRestart: () => void
  readonly onRetry: () => void
}) {
  const { view } = props
  if (view.status === 'running') return null
  const label = statusLabel(view)

  if (!view.attached && view.status === 'connecting') {
    return (
      <Empty role="status" className="bg-card absolute inset-0 z-10">
        <EmptyDescription>{label}</EmptyDescription>
      </Empty>
    )
  }
  if (!view.attached && view.status === 'failed') {
    return (
      <Empty role="alert" className="bg-card absolute inset-0 z-10 overflow-auto">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CircleAlert />
          </EmptyMedia>
          <EmptyTitle>Terminal unavailable</EmptyTitle>
          <EmptyDescription>{label}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button type="button" size="xs" variant="outline" onClick={props.onRetry}>
            <RefreshCw /> Retry
          </Button>
        </EmptyContent>
      </Empty>
    )
  }
  return (
    <div
      role="status"
      className="border-border bg-card text-muted-foreground flex h-8 shrink-0 items-center justify-between gap-2 border-t px-3 text-[11.5px]"
    >
      <span className="truncate font-mono">{label}</span>
      {view.status === 'exited' ? (
        <Button type="button" variant="outline" size="xs" className="h-6 text-[11px]" onClick={props.onRestart}>
          Restart
        </Button>
      ) : null}
      {view.status === 'failed' ? (
        <Button type="button" variant="outline" size="xs" className="h-6 text-[11px]" onClick={props.onRetry}>
          Retry
        </Button>
      ) : null}
    </div>
  )
}
