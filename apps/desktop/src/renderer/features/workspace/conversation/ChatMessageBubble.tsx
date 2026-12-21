import type { ChatMessageSender } from '@watchtower/shared/schemas/chat-messages'
import { MessagesSquare } from 'lucide-react'
import type { ReactNode } from 'react'

import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { cn } from '@/renderer/platform/lib/utils'

import { useChatReference } from '../prompt/chat-reference-hooks.js'

const AVATAR_CLASS =
  'flex size-7 shrink-0 items-center justify-center rounded-full bg-[oklch(0.6_0.13_270/0.14)] text-[oklch(0.6_0.13_270)]'

/** Who wrote the message: a Delegated Task reporting back, the chat that started this one, or another chat's agent. */
function senderRole(sender: ChatMessageSender): string {
  if (sender.delegation?.from === 'delegate') return 'delegated task'
  if (sender.delegation?.from === 'parent') return 'parent chat'
  return 'agent'
}

/**
 * A reply from another chat's agent, shown as a message in a conversation: the sending chat's avatar and name, then
 * the message in a bubble that mirrors the user's on the other side. The avatar and the name open the sending chat.
 */
export function ChatMessageBubble({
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
    <div className="flex min-w-0 items-start gap-2.5">
      {ready ? (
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
      )}
      <div className="min-w-0 flex-1 space-y-1">
        <p className="flex min-w-0 items-baseline gap-1.5 text-xs">
          {ready ? (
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
          )}
          <span className="text-muted-foreground shrink-0">{unavailable ? sender.title : senderRole(sender)}</span>
        </p>
        {children}
      </div>
    </div>
  )
}
