import type { AgentRequest, AgentRequestDecision } from '@watchtower/shared/schemas/execution'
import { createContext, useContext } from 'react'

import type { ResponseDeliveryState } from './request-controls.js'

/** What every part of one request card reads: the request, its queue position and whether it can still be answered. */
export interface RequestCardContextValue {
  readonly request: AgentRequest
  readonly runId: string
  readonly waitingCount: number
  readonly delivery: ResponseDeliveryState | null
  /** True once a response is on its way or its delivery is unknown, so no second answer is sent. */
  readonly disabled: boolean
  readonly onRespond: (decision: AgentRequestDecision) => void
}

export const RequestCardContext = createContext<RequestCardContextValue | null>(null)

export function useRequestCard(): RequestCardContextValue {
  const value = useContext(RequestCardContext)
  if (value === null) throw new Error('useRequestCard must be used inside a RequestCard')
  return value
}
