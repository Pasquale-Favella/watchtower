import type {
  WorkspaceConnection,
  WorkspaceConnectionInspection,
} from '@watchtower/shared/schemas/workspace-connections'

import { remoteData } from '@/renderer/platform/lib/remote.js'

import { useWorkspaceConnectionCatalog } from '../connections/connection-hooks.js'
import { useRememberedAgentChoices } from './agent-preferences.js'
import { catalogView, connectionEffort, knownModels, type ModelChoice, withCallerInspection } from './catalog.js'
import { connectionInstanceId } from './connection-identity.js'
import { useHarnessModelPreferences } from './harness-preferences-hooks.js'
import { withCustomModels } from './model-preferences.js'
import { resolveAgentChoice } from './selection.js'

export interface AgentChoiceInput {
  readonly connections: readonly WorkspaceConnection[]
  readonly connectionId: string
  readonly modelId: string
  readonly modeId: string
  readonly choiceMade?: boolean | undefined
  readonly ranModelId?: string | undefined
  /** Wins while it describes the selected connection, since it can carry session facts. */
  readonly inspection?: WorkspaceConnectionInspection | null | undefined
  /** Used when the agent's catalog is session-scoped. */
  readonly sessionModels?: readonly ModelChoice[] | undefined
}

/**
 * The picker and the composer call this with the same input, so a submission uses what the picker shows without writing
 * the resolution back.
 */
export function useAgentChoice(input: AgentChoiceInput) {
  const { connectionId } = input
  const remembered = useRememberedAgentChoices()
  const selectedConnection = input.connections.find(connection => connection.connectionId === connectionId) ?? null
  const own = useWorkspaceConnectionCatalog(connectionId)
  const callerInspection = input.inspection && input.inspection.connectionId === connectionId ? input.inspection : null
  // The caller's facts win; the own read still reports a running refresh and a failed one.
  const catalog = withCallerInspection(own.inspection, callerInspection)
  const inspection = remoteData(catalog)
  const preferences = useHarnessModelPreferences(selectedConnection ? connectionInstanceId(selectedConnection) : null)
  // Hidden models stay valid, so a hidden choice is kept.
  const view = withCustomModels(
    catalogView({ inspection: catalog, sessionModels: input.sessionModels }),
    preferences.customModels,
  )
  const models = knownModels(view)
  const resolved = resolveAgentChoice({
    conversation: { modelId: input.modelId, modeId: input.modeId },
    choiceMade: input.choiceMade,
    ranModelId: input.ranModelId,
    remembered: remembered.choiceFor(connectionId),
    models,
    connectionEffort: connectionEffort(inspection),
  }).choice
  return { remembered, selectedConnection, own, catalog, inspection, view, models, resolved }
}
