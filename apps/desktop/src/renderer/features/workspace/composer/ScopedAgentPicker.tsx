import { remoteData } from '@/renderer/platform/lib/remote.js'

import { useWorkspaceConnectionCatalog, useWorkspaceConnections } from '../connections/connection-hooks.js'
import { agentPreference, type AgentScope, AgentScopeContext, scopedAgentChanges } from '../model-picker/agent-scope.js'
import { AgentPicker } from './AgentPicker.js'

/** The composer's picker for an agent that no draft holds, such as one kept in a setting. */
export function ScopedAgentPicker({ scope }: { readonly scope: AgentScope }): React.JSX.Element {
  const connections = remoteData(useWorkspaceConnections())?.items ?? []
  const agent = scope.agent ? agentPreference(scope.agent) : null
  const inspection = remoteData(useWorkspaceConnectionCatalog(agent?.connectionId ?? '').inspection)
  const change = scopedAgentChanges(scope, connections, inspection?.capabilities.configOptions)
  return (
    <AgentScopeContext value={scope}>
      <AgentPicker
        connections={connections}
        connectionId={agent?.connectionId ?? ''}
        modelId={agent?.modelId ?? ''}
        modeId={agent?.modeId ?? ''}
        choiceMade
        configValues={agent?.configValues ?? {}}
        onConnectionChange={change.connection}
        onModelChange={change.model}
        onModeChange={change.mode}
        onConfigValueChange={change.configValue}
      />
    </AgentScopeContext>
  )
}
