import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import type { ConversationId, ProjectId, TaskId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import { createContext, type ReactNode, useContext } from 'react'

import type { ConversationDetailsItems } from './use-conversation-details-items.js'

/** What the conversation details card describes and the panels it can open. */
export interface ConversationDetailsTarget {
  readonly taskId?: TaskId | undefined
  readonly conversationId?: ConversationId | null | undefined
  readonly projectId?: ProjectId | undefined
  readonly checkoutId?: WorkspaceCheckoutId | undefined
  readonly workspacePath?: string | undefined
  readonly isScratch?: boolean | undefined
  /** Replaces the Task's own branch controls, e.g. the new-chat checkout picker. */
  readonly checkoutControls?: ReactNode
  readonly onOpenDiff?: (() => void) | undefined
  readonly onOpenFiles?: (() => void) | undefined
  readonly onOpenPullRequests?: (() => void) | undefined
  readonly onOpenSideChat?: ((id: string) => void) | undefined
}

/** What every conversation details section reads: the target, which items are shown, and the shared run state. */
export interface ConversationDetailsContextValue {
  readonly target: ConversationDetailsTarget
  readonly visible: ConversationDetailsItems
  /** The checkout the version-control rows act on; null without a Project. */
  readonly scope: CheckoutScope | null
  /** True while a Run may still be changing the checkout, so git actions stay blocked. */
  readonly activeRun: boolean
  /** Announces a result to screen readers through the card's live region. */
  readonly announce: (message: string) => void
}

export const ConversationDetailsContext = createContext<ConversationDetailsContextValue | null>(null)

export function useConversationDetails(): ConversationDetailsContextValue {
  const value = useContext(ConversationDetailsContext)
  if (value === null) throw new Error('useConversationDetails must be used inside ConversationDetailsSections')
  return value
}
