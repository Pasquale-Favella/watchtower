import type { AgentAccessMode } from '@watchtower/shared/schemas/execution'
import { DEFAULT_AGENT_ACCESS_MODE } from '@watchtower/shared/schemas/execution'

export interface TransitionEndpoint {
  readonly connectionId: string
  readonly modelId?: string | null | undefined
  readonly accessMode?: AgentAccessMode | null | undefined
}

/**
 * A resumed native session survives model, effort or access changes because each Run re-applies
 * them. A fresh start on the same connection is not a handoff.
 */
export type ConversationTransition =
  | { readonly kind: 'native-session'; readonly modelChanged: boolean; readonly accessChanged: boolean }
  | { readonly kind: 'handoff'; readonly sourceConnectionId: string }
  | { readonly kind: 'fresh' }

export function classifyConversationTransition(input: {
  readonly source: TransitionEndpoint | null
  readonly target: TransitionEndpoint
  readonly resumesNativeSession: boolean
}): ConversationTransition {
  if (input.resumesNativeSession) {
    return {
      kind: 'native-session',
      modelChanged: (input.source?.modelId ?? null) !== (input.target.modelId ?? null),
      accessChanged:
        (input.source?.accessMode ?? DEFAULT_AGENT_ACCESS_MODE) !==
        (input.target.accessMode ?? DEFAULT_AGENT_ACCESS_MODE),
    }
  }
  if (input.source === null || input.source.connectionId === input.target.connectionId) return { kind: 'fresh' }
  return { kind: 'handoff', sourceConnectionId: input.source.connectionId }
}
