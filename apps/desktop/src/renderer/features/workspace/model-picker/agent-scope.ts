import type { AgentConfigOption } from '@watchtower/shared/schemas/execution'
import type { WorkspaceConnection } from '@watchtower/shared/schemas/workspace-connections'
import { createContext, useContext } from 'react'

import { withoutModelSpecificConfigValues } from './config-values.js'

/** Null ids mean the agent's own default. */
export interface AgentSelection {
  readonly driverId: string
  readonly connectionId: string
  readonly modelId: string | null
  readonly modeId: string | null
  readonly configValues?: Readonly<Record<string, string>> | undefined
}

export interface AgentScope {
  readonly agent: AgentSelection | null
  /** One pick can change the agent more than once, so each change starts from the latest value. */
  readonly update: (change: (current: AgentSelection | null) => AgentSelection | null) => void
}

/** Inside it, the pickers read and save this agent instead of the one remembered for new chats. */
export const AgentScopeContext = createContext<AgentScope | null>(null)
export const useAgentScope = (): AgentScope | null => useContext(AgentScopeContext)

export interface AgentSelectionChange {
  readonly connectionId?: string | undefined
  readonly modelId?: string | undefined
  readonly modeId?: string | undefined
  readonly configValues?: Readonly<Record<string, string>> | undefined
}

/** An agent of another connection starts from its defaults. A connection that is not detected cannot be picked. */
export function withAgentChange(
  current: AgentSelection | null,
  change: AgentSelectionChange,
  connections: readonly WorkspaceConnection[],
): AgentSelection | null {
  const connectionId = change.connectionId ?? current?.connectionId
  let base = current
  if (connectionId !== current?.connectionId) {
    const connection = connections.find(item => item.connectionId === connectionId)
    if (!connection) return current
    base = { driverId: connection.driverId, connectionId: connection.connectionId, modelId: null, modeId: null }
  }
  if (!base) return null
  return {
    ...base,
    ...('modelId' in change ? { modelId: change.modelId || null } : {}),
    ...('modeId' in change ? { modeId: change.modeId || null } : {}),
    ...('configValues' in change ? { configValues: change.configValues } : {}),
  }
}

/**
 * What a picker's callbacks do to the agent of a scope. The options start from the agent as it is then: one pick can
 * change the connection first, and the options on screen still belong to the one before. A scope without an agent takes
 * the connection on screen, or a model picked there would be lost.
 */
export function scopedAgentChanges(
  { update }: Pick<AgentScope, 'update'>,
  connections: readonly WorkspaceConnection[],
  declaredOptions: readonly AgentConfigOption[] = [],
  shownConnectionId?: string,
) {
  const change = (next: (current: AgentSelection | null) => AgentSelectionChange) =>
    update(current =>
      withAgentChange(
        current,
        { ...(current ? {} : { connectionId: shownConnectionId }), ...next(current) },
        connections,
      ),
    )
  return {
    connection: (connectionId: string) => change(() => ({ connectionId })),
    model: (modelId: string) =>
      change(current => ({
        modelId,
        modeId: '',
        configValues: withoutModelSpecificConfigValues(current?.configValues ?? {}, declaredOptions),
      })),
    mode: (modeId: string, modelId: string) => change(() => ({ modelId, modeId })),
    configValue: (id: string, value: string) =>
      change(current => ({ configValues: { ...current?.configValues, [id]: value } })),
  }
}

/** Blank ids, not absent ones: the agent's default is a choice here, so an earlier Run's model does not replace it. */
export const agentPreference = (agent: AgentSelection) => ({
  connectionId: agent.connectionId,
  modelId: agent.modelId ?? '',
  modeId: agent.modeId ?? '',
  configValues: agent.configValues,
})
