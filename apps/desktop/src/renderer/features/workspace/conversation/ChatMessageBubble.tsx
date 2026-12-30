import type { ChatMessageSender } from '@watchtower/shared/schemas/chat-messages'
import type { DirectorMessage } from '@watchtower/shared/schemas/director-message'
import { MessagesSquare } from 'lucide-react'
import type { ReactNode } from 'react'

import { WatchtowerMascot } from '@/renderer/components/mascot/WatchtowerMascot'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { cn } from '@/renderer/platform/lib/utils'
import { navigateToSection } from '@/renderer/platform/navigation'

import { useChatReference } from '../prompt/chat-reference-hooks.js'

const AVATAR_CLASS =
  'flex size-7 shrink-0 items-center justify-center rounded-full bg-[oklch(0.6_0.13_270/0.14)] text-[oklch(0.6_0.13_270)]'

/** A Delegated Task reporting back, the chat that started this one, or another chat's agent. */
function senderRole(sender: ChatMessageSender): string {
  if (sender.delegation?.from === 'delegate') return 'delegated task'
  if (sender.delegation?.from === 'parent') return 'parent chat'
  return 'agent'
}

/** Mirrors the user's bubble on the other side. */
function MessageBubble({
  avatar,
  name,
  role,
  action,
  children,
}: {
  readonly avatar: ReactNode
  readonly name: ReactNode
  readonly role: string
  readonly action?: ReactNode
  readonly children: ReactNode
}): React.JSX.Element {
  return (
    <div className="flex min-w-0 items-start gap-2.5">
      {avatar}
      <div className="min-w-0 flex-1 space-y-1">
        <p className="flex min-w-0 items-baseline gap-1.5 text-xs">
          {name}
          <span className="text-muted-foreground shrink-0">{role}</span>
          {action}
        </p>
        {children}
      </div>
    </div>
  )
}

/** The avatar and name open the sending chat. */
function ChatMessageBubble({
  sender,
  children,
}: {
  readonly sender: ChatMessageSender
  readonly children: ReactNode
}): React.JSX.Element {
  const chat = useChatReference({ taskId: sender.taskId, conversationId: sender.conversationId })
  const ready = chat.status === 'ready'
  const title = ready ? chat.title : sender.title
  const unavailable = chat.status === 'unavailable'
  const avatar = <MessagesSquare aria-hidden className="size-3.5" />
  return (
    <MessageBubble
      avatar={
        ready ? (
          <TextTooltip
            label={`Open chat: ${title}`}
            trigger={
              <button
                type="button"
                tabIndex={-1}
                aria-hidden
                className={cn(AVATAR_CLASS, 'hover:ring-ring/30 transition-shadow hover:ring-2')}
                onClick={chat.open}
              >
                {avatar}
              </button>
            }
          />
        ) : (
          <span aria-hidden className={cn(AVATAR_CLASS, unavailable && 'opacity-60')}>
            {avatar}
          </span>
        )
      }
      name={
        ready ? (
          <button
            type="button"
            className="text-foreground focus-visible:ring-ring/50 min-w-0 truncate rounded-sm font-medium outline-none hover:underline focus-visible:ring-3"
            aria-label={`Open chat ${title}`}
            onClick={chat.open}
          >
            {title}
          </button>
        ) : (
          <span className={cn('min-w-0 truncate font-medium', unavailable && 'text-muted-foreground')}>
            {unavailable ? 'Chat no longer available' : title}
          </span>
        )
      }
      role={unavailable ? sender.title : senderRole(sender)}
    >
      {children}
    </MessageBubble>
  )
}

function retriedMessage({ author, sender }: DirectorMessage): string {
  if (sender) return `the message from ${sender.title}`
  if (author === 'director') return 'its message'
  return author === 'delegation' ? 'the turn for a delegated task' : 'your message'
}

function directorRole(director: DirectorMessage): string {
  const { approvedBy, retry } = director
  const authority = approvedBy === 'user' ? 'approved by you' : 'sent for you'
  if (!retry) return authority
  return `started ${retriedMessage(director)} again, ${authority}`
}

function DirectorMessageBubble({
  director,
  children,
}: {
  readonly director: DirectorMessage
  readonly children: ReactNode
}): React.JSX.Element {
  return (
    <MessageBubble
      avatar={
        <span aria-hidden className={cn(AVATAR_CLASS, 'bg-primary/12 text-primary')}>
          <WatchtowerMascot mood="idle" character="director" className="size-4" />
        </span>
      }
      name={<span className="font-medium">Director</span>}
      role={directorRole(director)}
      action={
        <button
          type="button"
          className="text-muted-foreground focus-visible:ring-ring/50 ml-auto shrink-0 rounded-sm outline-none hover:underline focus-visible:ring-3"
          onClick={() => navigateToSection('director')}
        >
          View in Director
        </button>
      }
    >
      {children}
    </MessageBubble>
  )
}

export function AgentMessageBubble({
  sender,
  director,
  children,
}: {
  readonly sender: ChatMessageSender | undefined
  readonly director: DirectorMessage | undefined
  readonly children: ReactNode
}): ReactNode {
  if (sender) return <ChatMessageBubble sender={sender}>{children}</ChatMessageBubble>
  if (director) return <DirectorMessageBubble director={director}>{children}</DirectorMessageBubble>
  return children
}
