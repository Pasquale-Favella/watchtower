import type { ChatLinkTarget } from '@watchtower/shared/chat-links'

import { useChatReference } from './chat-reference-hooks.js'
import { PromptReferenceChip } from './PromptReferenceChip.js'

/** A chat link in a message: a chip with the chat's current title that opens the chat. */
export function ChatReferenceChip({
  target,
  label,
}: {
  readonly target: ChatLinkTarget
  readonly label: string
}): React.JSX.Element {
  const chat = useChatReference(target)
  if (chat.status === 'unavailable')
    return (
      <span className="opacity-70" aria-label={`Chat no longer available: ${label}`}>
        <PromptReferenceChip kind="conversation" label="Chat no longer available" title={label} />
      </span>
    )
  const title = chat.status === 'ready' ? chat.title : label
  return (
    <button
      type="button"
      className="inline-flex max-w-full min-w-0 align-baseline"
      aria-label={`Open chat ${title}`}
      disabled={chat.status !== 'ready'}
      onClick={chat.status === 'ready' ? chat.open : undefined}
    >
      <PromptReferenceChip kind="conversation" label={title} title={`Open chat: ${title}`} />
    </button>
  )
}
