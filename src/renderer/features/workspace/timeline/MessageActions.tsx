import { CheckIcon, CopyIcon, GitFork, Reply } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { cn } from '@/renderer/platform/lib/utils'

import { formatMessageTime } from './message-time.js'
import { useCopyStatus } from './use-copy-status.js'

/**
 * The action row under a chat message. Compose it from `MessageActionsTime`, `MessageActionsCopy` and, under a
 * finished response, `MessageActionsReply` and `MessageActionsFork`. Hover or focus reveals the row; it stays out of
 * the reading flow until the reader asks for it.
 */
function MessageActions({ className, ...props }: React.ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      data-slot="message-actions"
      className={cn(
        'text-muted-foreground flex flex-wrap items-center gap-2 text-xs opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100',
        className,
      )}
      {...props}
    />
  )
}

/** When the message was written; the tooltip gives the full timestamp. */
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

/** Copies the message text. Empty text, as while a response streams, leaves the action out. */
function MessageActionsCopy({
  text,
  label,
}: {
  readonly text: string
  readonly label: string
}): React.JSX.Element | null {
  if (!text) return null
  // The button sits directly in the row, so it is hidden and revealed with the row.
  return <CopyTextButton text={text} label={label} slot="message-actions-copy" />
}

/** One icon action of the row, named by its tooltip and accessible label. */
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
  /** The label while the action runs. */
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

/** Quotes the response into the composer as a reply chip. */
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

/** Starts a new chat holding the conversation through this response. */
function MessageActionsFork({
  onFork,
  busy = false,
  disabled = false,
}: {
  readonly onFork: () => void
  /** This response is being forked. */
  readonly busy?: boolean
  /** Another response of the chat is being forked. */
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

/**
 * A function text is read when the button is pressed, for text that is not at hand yet. While it loads the button is
 * busy, and a failed read reports why instead of copying something else.
 */
export function CopyTextButton({
  text,
  label,
  slot,
}: {
  readonly text: string | (() => Promise<string>)
  readonly label: string
  /** The `data-slot` of the button, when a compound places it. */
  readonly slot?: string
}): React.JSX.Element {
  const [status, setStatus] = useCopyStatus()
  const [failure, setFailure] = useState('Could not copy to clipboard')
  const copied = status === 'copied'
  const copy = async () => {
    if (status === 'copying') return
    if (!navigator.clipboard) {
      setFailure('Could not copy to clipboard')
      setStatus('failed')
      return
    }
    let value: string
    if (typeof text === 'string') value = text
    else {
      setStatus('copying')
      try {
        value = await text()
      } catch (cause) {
        setFailure(
          cause instanceof Error && cause.message
            ? `Could not copy: ${cause.message}`
            : 'Could not load the text to copy',
        )
        setStatus('failed')
        return
      }
    }
    try {
      await navigator.clipboard.writeText(value)
      setStatus('copied')
    } catch {
      setFailure('Could not copy to clipboard')
      setStatus('failed')
    }
  }
  return (
    <TextTooltip
      label={status === 'failed' ? failure : status === 'copying' ? `${label}, loading` : label}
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
          {status === 'failed' && (
            <span role="status" className="sr-only">
              {failure}
            </span>
          )}
        </Button>
      }
    />
  )
}
