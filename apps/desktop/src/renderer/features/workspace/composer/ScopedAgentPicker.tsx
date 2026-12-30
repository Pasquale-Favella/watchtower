import { remoteData } from '@/renderer/platform/lib/remote.js'

import { useWorkspaceConnectionCatalog, useWorkspaceConnections } from '../connections/connection-hooks.js'
import {
  agentPreference,
  type AgentScope,
  AgentScopeContext,
  type AgentSelectionChange,
  withAgentChange,
} from '../model-picker/agent-scope.js'
import { withoutModelSpecificConfigValues } from '../model-picker/config-values.js'
import { AgentPicker } from './AgentPicker.js'

/** The composer's picker for an agent that no draft holds, such as one kept in a setting. */
export function ScopedAgentPicker({ scope }: { readonly scope: AgentScope }): React.JSX.Element {
  const connections = remoteData(useWorkspaceConnections())?.items ?? []
  const agent = scope.agent ? agentPreference(scope.agent) : null
  const inspection = remoteData(useWorkspaceConnectionCatalog(agent?.connectionId ?? '').inspection)
  const change = (value: AgentSelectionChange) => scope.update(current => withAgentChange(current, value, connections))
  return (
    <AgentScopeContext value={scope}>
      <AgentPicker
        connections={connections}
        connectionId={agent?.connectionId ?? ''}
        modelId={agent?.modelId ?? ''}
        modeId={agent?.modeId ?? ''}
        choiceMade
        configValues={agent?.configValues ?? {}}
        onConnectionChange={connectionId => change({ connectionId })}
        onModelChange={modelId =>
          scope.update(current =>
            withAgentChange(
              current,
              {
                modelId,
                modeId: '',
                configValues: withoutModelSpecificConfigValues(
                  current?.configValues ?? {},
                  inspection?.capabilities.configOptions ?? [],
                ),
              },
              connections,
            ),
          )
        }
        onModeChange={(modeId, modelId) => change({ modelId, modeId })}
        onConfigValueChange={(id, value) =>
          scope.update(current =>
            withAgentChange(current, { configValues: { ...current?.configValues, [id]: value } }, connections),
          )
        }
      />
    </AgentScopeContext>
  )
}
