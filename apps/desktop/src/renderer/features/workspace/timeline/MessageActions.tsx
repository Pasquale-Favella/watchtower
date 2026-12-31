import { CheckIcon, CopyIcon, GitFork, Reply } from 'lucide-react'

import { Button } from '@/renderer/components/ui/button'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { reportOperation } from '@/renderer/platform/lib/error-toast.js'
import { cn } from '@/renderer/platform/lib/utils'

import { formatMessageTime } from './message-time.js'
import { useCopyStatus } from './use-copy-status.js'

/** Hover or focus reveals the row; without a mouse it is always there. */
function MessageActions({ className, ...props }: React.ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      data-slot="message-actions"
      className={cn(
        'text-muted-foreground flex flex-wrap items-center gap-2 text-xs opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100 pointer-coarse:opacity-100',
        className,
      )}
      {...props}
    />
  )
}

function MessageActionsTime({ timestamp }: { readonly timestamp: string }): React.JSX.Element {
  return (
    <TextTooltip
      label={timestamp}
      trigger={
        <time data-slot="message-actions-time" dateTime={timestamp}>
          {formatMessageTime(timestamp)}
        </time>
      }
    />
  )
}

/** Empty text, as while a response streams, leaves the action out. */
function MessageActionsCopy({
  text,
  label,
}: {
  readonly text: string
  readonly label: string
}): React.JSX.Element | null {
  if (!text) return null
  // Sits directly in the row, so it is hidden and revealed with it.
  return <CopyTextButton text={text} label={label} slot="message-actions-copy" />
}

function MessageActionsButton({
  label,
  busyLabel,
  busy = false,
  disabled = false,
  onClick,
  children,
  slot,
}: {
  readonly label: string
  readonly busyLabel?: string
  readonly busy?: boolean
  readonly disabled?: boolean
  readonly onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
  readonly children: React.ReactNode
  readonly slot: string
}): React.JSX.Element {
  const name = busy && busyLabel ? busyLabel : label
  return (
    <TextTooltip
      label={name}
      trigger={
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-slot={slot}
          aria-label={name}
          aria-busy={busy || undefined}
          disabled={busy || disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      }
    />
  )
}

function MessageActionsReply({ onReply }: { readonly onReply: (trigger: HTMLElement) => void }): React.JSX.Element {
  return (
    <MessageActionsButton
      slot="message-actions-reply"
      label="Reply to this response"
      onClick={event => onReply(event.currentTarget)}
    >
      <Reply aria-hidden />
    </MessageActionsButton>
  )
}

function MessageActionsFork({
  onFork,
  busy = false,
  disabled = false,
}: {
  readonly onFork: () => void
  readonly busy?: boolean
  readonly disabled?: boolean
}): React.JSX.Element {
  return (
    <MessageActionsButton
      slot="message-actions-fork"
      label="Fork from this response"
      busyLabel="Forking this response…"
      busy={busy}
      disabled={disabled}
      onClick={() => onFork()}
    >
      <GitFork aria-hidden className={cn(busy && 'animate-pulse')} />
    </MessageActionsButton>
  )
}

export { MessageActions, MessageActionsCopy, MessageActionsFork, MessageActionsReply, MessageActionsTime }

/** Shared by copies of loaded text: the clipboard is their one target. */
const COPY_TOAST_ID = 'workspace:copy'

async function copyText(text: string | (() => Promise<string>)): Promise<void> {
  if (!navigator.clipboard) throw new Error('The clipboard is unavailable.')
  const value = typeof text === 'string' ? text : await text()
  await navigator.clipboard.writeText(value)
}

/**
 * A function text is read on press, for text not loaded yet; a failed read reports why instead of copying something
 * else. Such text needs a `toastId` of its own, so another copy does not close its failure.
 */
export function CopyTextButton({
  text,
  label,
  slot,
  toastId = COPY_TOAST_ID,
}: {
  readonly text: string | (() => Promise<string>)
  readonly label: string
  readonly toastId?: string | undefined
  readonly slot?: string
}): React.JSX.Element {
  const [status, setStatus] = useCopyStatus()
  const copied = status === 'copied'
  const copy = async () => {
    if (status === 'copying') return
    if (typeof text !== 'string') setStatus('copying')
    const done = await reportOperation(toastId, "Couldn't copy to the clipboard", copyText(text), cause =>
      cause instanceof Error && cause.message ? cause.message : 'The clipboard is unavailable.',
    )
    setStatus(done ? 'copied' : 'idle')
  }
  return (
    <TextTooltip
      label={status === 'copying' ? `${label}, loading` : label}
      trigger={
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          {...(slot ? { 'data-slot': slot } : {})}
          aria-label={copied ? `${label} copied` : label}
          aria-busy={status === 'copying'}
          disabled={status === 'copying'}
          onClick={() => void copy()}
        >
          {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
        </Button>
      }
    />
  )
}
