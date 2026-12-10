import { PanelRight, SquareMenu, SquareTerminal } from 'lucide-react'
import type { ReactNode } from 'react'

import {
  ChatHeader,
  ChatHeaderBreadcrumb,
  ChatHeaderParentTask,
  ChatHeaderProject,
  ChatHeaderTitle,
  ChatHeaderToggle,
  ChatHeaderToggleBadge,
  ChatHeaderToggles,
} from './chat-header.js'
import type { ParentTaskLink } from '../delegation/chat-delegation-hooks.js'
import { submitModifier } from '../platform-labels.js'
import type { ConversationDetailsMode } from '../conversation-details/use-conversation-details-layout.js'

interface Props {
  readonly project: ReactNode
  readonly title: string
  readonly parentTask?: ParentTaskLink | null
  readonly terminalOpen?: boolean
  readonly onToggleTerminal?: (() => void) | undefined
  readonly panelOpen?: boolean
  readonly onTogglePanel?: (() => void) | undefined
  readonly detailsOpen: boolean
  readonly detailsMode: ConversationDetailsMode
  readonly onToggleDetails: (() => void) | undefined
  readonly relatedDelegationCount?: number | undefined
}

export function WorkspaceChatHeader(props: Props): React.JSX.Element {
  const relatedCount = props.relatedDelegationCount ?? 0
  const relatedLabel = `${relatedCount} delegated task${relatedCount === 1 ? '' : 's'}`
  return (
    <ChatHeader>
      <ChatHeaderBreadcrumb>
        <ChatHeaderProject>{props.project}</ChatHeaderProject>
        {props.parentTask && <ChatHeaderParentTask title={props.parentTask.title} onOpen={props.parentTask.open} />}
        <ChatHeaderTitle>{props.title}</ChatHeaderTitle>
      </ChatHeaderBreadcrumb>
      <ChatHeaderToggles>
        <ChatHeaderToggle
          label="Conversation details"
          hint={relatedCount > 0 ? relatedLabel : undefined}
          tooltipSide="left"
          pressed={props.detailsOpen}
          onToggle={props.onToggleDetails}
          popover={props.detailsMode === 'popover'}
          controls="conversation-details-panel"
        >
          <SquareMenu />
          <ChatHeaderToggleBadge count={relatedCount} />
        </ChatHeaderToggle>
        <ChatHeaderToggle
          label="Terminal"
          hint={props.onToggleTerminal ? `${submitModifier}+J` : 'Available after the first message'}
          pressed={props.terminalOpen ?? false}
          onToggle={props.onToggleTerminal}
        >
          <SquareTerminal />
        </ChatHeaderToggle>
        <ChatHeaderToggle
          label="Right panel"
          hint={props.onTogglePanel ? `${submitModifier}+Alt+B` : 'Right panel is unavailable'}
          pressed={props.panelOpen ?? false}
          onToggle={props.onTogglePanel}
        >
          <PanelRight />
        </ChatHeaderToggle>
      </ChatHeaderToggles>
    </ChatHeader>
  )
}
