import '@xterm/xterm/css/xterm.css'

import {
  TERMINAL_DEFAULT_COLS,
  TERMINAL_DEFAULT_ROWS,
  type TerminalId,
  type TerminalOwner,
} from '@watchtower/shared/schemas/terminal'
import type { TaskId } from '@watchtower/shared/schemas/workspace'
import { type CSSProperties, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { ContextMenu, ContextMenuTrigger } from '@/renderer/components/ui/context-menu'
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from '@/renderer/components/ui/dropdown-menu'
import { cn } from '@/renderer/platform/lib/utils'

import type { TerminalPaneStatus } from './terminal-storage.js'
import { type PaneView, useTerminalPane } from './use-terminal-pane.js'

const STATUS_LABEL: Record<Exclude<TerminalPaneStatus, 'running' | 'connecting'>, string> = {
  exited: '[process exited]',
  failed: 'Terminal unavailable.',
  ended: 'Terminal closed.',
}

/** Footer text for a pane that is not streaming. Running and connecting panes show none. */
function statusLabel(view: PaneView): string {
  switch (view.status) {
    case 'exited':
      return view.exitCode === null ? STATUS_LABEL.exited : `${STATUS_LABEL.exited} code ${view.exitCode}`
    case 'failed':
      return view.message ?? STATUS_LABEL.failed
    case 'ended':
      return STATUS_LABEL.ended
    case 'running':
    case 'connecting':
      return ''
  }
}

/** A selected range of terminal output, with 1-based buffer line numbers. */
export interface TerminalExcerpt {
  readonly terminalId: TerminalId
  readonly lineStart: number
  readonly lineEnd: number
  readonly text: string
}

export interface TerminalPaneProps {
  readonly taskId?: TaskId | undefined
  readonly target?: TerminalOwner | undefined
  readonly onOpenLink?: ((url: string) => void) | undefined
  readonly terminalId: TerminalId
  readonly label: string
  /** Shown in the drawer's current group. Hidden panes stay mounted so their output keeps flowing. */
  readonly visible: boolean
  readonly focused: boolean
  readonly className?: string | undefined
  readonly style?: CSSProperties | undefined
  readonly onFocusRequest: (terminalId: TerminalId) => void
  readonly onStatusChange: (terminalId: TerminalId, status: TerminalPaneStatus) => void
  /** Omitted when there is no Conversation to add the excerpt to. */
  readonly onAddToChat?: ((excerpt: TerminalExcerpt) => void) | undefined
}

/** One xterm instance bound to one session. */
export function TerminalPane({
  taskId,
  target,
  onOpenLink,
  terminalId,
  label,
  visible,
  focused,
  className,
  style,
  onFocusRequest,
  onStatusChange,
  onAddToChat,
}: TerminalPaneProps) {
  const owner = target ?? taskId
  if (!owner) throw new Error('A terminal owner is required')
  const { hostRef, termRef, view, session, reportRestartFailure } = useTerminalPane({
    owner,
    terminalId,
    onOpenLink,
    onStatusChange,
    visible,
    focused,
  })
  const [menuHasSelection, setMenuHasSelection] = useState(false)

  const restart = () => {
    const term = termRef.current
    session
      .restart(term?.cols ?? TERMINAL_DEFAULT_COLS, term?.rows ?? TERMINAL_DEFAULT_ROWS)
      .catch(reportRestartFailure)
  }

  const copySelection = () => {
    const text = termRef.current?.getSelection() ?? ''
    if (text) void navigator.clipboard.writeText(text).catch(() => undefined)
    termRef.current?.focus()
  }
  const paste = () => {
    void navigator.clipboard
      .readText()
      .then(text => {
        if (text) termRef.current?.paste(text)
        termRef.current?.focus()
      })
      .catch(() => undefined)
  }
  const addSelectionToChat = () => {
    const term = termRef.current
    const range = term?.getSelectionPosition()
    const text = term
      ?.getSelection()
      .replace(/\r\n?/g, '\n')
      .replace(/^\n+|\n+$/g, '')
    if (!term || !range || !text || !onAddToChat) return
    onAddToChat({ terminalId, lineStart: range.start.y + 1, lineEnd: range.end.y + 1, text })
    term.clearSelection()
    term.focus()
  }

  const showFooter = view.status !== 'running' && view.status !== 'connecting'
  const footer = statusLabel(view)

  return (
    <div
      hidden={!visible}
      data-terminal-pane={terminalId}
      aria-label={label}
      role="group"
      className={cn('relative flex min-h-0 min-w-0 flex-col', className)}
      style={style}
      onPointerDownCapture={() => onFocusRequest(terminalId)}
      onFocusCapture={() => onFocusRequest(terminalId)}
    >
      <ContextMenu onOpenChange={open => open && setMenuHasSelection(termRef.current?.hasSelection() ?? false)}>
        <ContextMenuTrigger
          render={<div ref={hostRef} className="min-h-0 flex-1 overflow-hidden px-2 pt-1.5 pb-1" />}
        />
        <DropdownMenuContent className="w-48">
          {onAddToChat ? (
            <DropdownMenuItem disabled={!menuHasSelection} onClick={addSelectionToChat}>
              Add to chat
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem disabled={!menuHasSelection} onClick={copySelection}>
            Copy
          </DropdownMenuItem>
          <DropdownMenuItem disabled={view.status !== 'running'} onClick={paste}>
            Paste
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => {
              termRef.current?.selectAll()
              termRef.current?.focus()
            }}
          >
            Select all
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              termRef.current?.clear()
              termRef.current?.focus()
            }}
          >
            Clear terminal
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              termRef.current?.scrollToBottom()
              termRef.current?.focus()
            }}
          >
            Jump to latest
          </DropdownMenuItem>
        </DropdownMenuContent>
      </ContextMenu>
      {showFooter ? (
        <div
          role="status"
          className="border-border bg-card text-muted-foreground flex h-8 shrink-0 items-center justify-between gap-2 border-t px-3 text-[11.5px]"
        >
          <span className="truncate font-mono">{footer}</span>
          {view.status === 'exited' ? (
            <Button type="button" variant="outline" size="xs" className="h-6 text-[11px]" onClick={restart}>
              Restart
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
