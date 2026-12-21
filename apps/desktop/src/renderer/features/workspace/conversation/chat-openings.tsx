import type { OpenedChat } from '@watchtower/shared/schemas/chat-messages'
import type * as React from 'react'

import { cn } from '@/renderer/platform/lib/utils'

import { ChatReferenceChip } from '../prompt/ChatReferenceChip.js'

/**
 * The link between a chat and the chats its agent opened (`chat_open`), shown both ways under the chat header.
 * Compose it from a `ChatOpeningsFrom` (this chat was opened by another) and a `ChatOpeningsOpened` (chats this
 * one opened); each chip reads the linked chat's current title and opens it.
 */
function ChatOpenings({ className, ...props }: React.ComponentProps<'section'>) {
  return (
    <section
      data-slot="chat-openings"
      aria-label="Linked chats"
      className={cn(
        'text-muted-foreground flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b px-4 py-1.5 text-xs',
        className,
      )}
      {...props}
    />
  )
}

/** The chat whose agent opened this one. */
function ChatOpeningsFrom({ taskId, conversationId }: { readonly taskId: string; readonly conversationId: string }) {
  return (
    <span data-slot="chat-openings-from" className="flex min-w-0 items-center gap-1.5">
      Opened by
      <ChatReferenceChip target={{ taskId, conversationId }} label="Opening chat" />
    </span>
  )
}

/** The chats this one's agent opened, newest first. */
function ChatOpeningsOpened({ chats }: { readonly chats: ReadonlyArray<OpenedChat> }) {
  if (chats.length === 0) return null
  return (
    <span data-slot="chat-openings-opened" className="flex min-w-0 flex-wrap items-center gap-1.5">
      {chats.length === 1 ? 'Opened a chat' : `Opened ${chats.length} chats`}
      {chats.map(chat => (
        <ChatReferenceChip
          key={chat.taskId}
          target={{ taskId: chat.taskId, conversationId: chat.conversationId }}
          label={chat.title || 'Chat'}
        />
      ))}
    </span>
  )
}

export { ChatOpenings, ChatOpeningsFrom, ChatOpeningsOpened }
