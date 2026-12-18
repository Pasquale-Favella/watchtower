import { PanelRight, SquareMenu, SquareTerminal } from 'lucide-react'

import type { ConversationDetailsMode } from '../conversation-details/use-conversation-details-layout.js'
import { submitModifier } from '../platform-labels.js'
import { ChatHeaderToggle, ChatHeaderToggleBadge } from './chat-header.js'

/**
 * The chat header's panel toggles, composed inside `ChatHeaderToggles`. Each is disabled without `onToggle`; the
 * details toggle opens the surrounding `Popover` while the details panel is a popover.
 */
export function ChatHeaderDetailsToggle({
  open,
  mode,
  onToggle,
  relatedDelegationCount = 0,
}: {
  readonly open: boolean
  readonly mode: ConversationDetailsMode
  readonly onToggle: (() => void) | undefined
  readonly relatedDelegationCount?: number | undefined
}): React.JSX.Element {
  const relatedLabel = `${relatedDelegationCount} delegated task${relatedDelegationCount === 1 ? '' : 's'}`
  return (
    <ChatHeaderToggle
      label="Conversation details"
      hint={relatedDelegationCount > 0 ? relatedLabel : undefined}
      tooltipSide="left"
      pressed={open}
      onToggle={onToggle}
      popover={mode === 'popover'}
      controls="conversation-details-panel"
    >
      <SquareMenu />
      <ChatHeaderToggleBadge count={relatedDelegationCount} />
    </ChatHeaderToggle>
  )
}

export function ChatHeaderTerminalToggle({
  open,
  onToggle,
}: {
  readonly open: boolean
  readonly onToggle: (() => void) | undefined
}): React.JSX.Element {
  return (
    <ChatHeaderToggle
      label="Terminal"
      hint={onToggle ? `${submitModifier}+J` : 'Available after the first message'}
      pressed={open}
      onToggle={onToggle}
    >
      <SquareTerminal />
    </ChatHeaderToggle>
  )
}

export function ChatHeaderPanelToggle({
  open,
  onToggle,
}: {
  readonly open: boolean
  readonly onToggle: (() => void) | undefined
}): React.JSX.Element {
  return (
    <ChatHeaderToggle
      label="Right panel"
      hint={onToggle ? `${submitModifier}+Alt+B` : 'Right panel is unavailable'}
      pressed={open}
      onToggle={onToggle}
    >
      <PanelRight />
    </ChatHeaderToggle>
  )
}
