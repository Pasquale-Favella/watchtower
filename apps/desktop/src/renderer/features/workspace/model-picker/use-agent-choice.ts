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
  /** The caller's own choice. A blank pair means no choice was made. */
  readonly modelId: string
  readonly modeId: string
  /** Caller-held inspection. It wins while it describes the selected connection, since it can carry session facts. */
  readonly inspection?: WorkspaceConnectionInspection | null | undefined
  /** Models observed in the Conversation's native session. Used when the agent's catalog is session-scoped. */
  readonly sessionModels?: readonly ModelChoice[] | undefined
}

/**
 * The model and effort a composer shows and submits for its selected connection: the caller's choice, then the one
 * remembered for the connection, then the agent default, checked against the live and custom models. The agent picker
 * and the composer that renders it both call this with the same input, so a submission uses what the picker shows
 * without the picker writing its resolution back to the caller.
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
  // Selections validate against live plus custom models. Hidden models stay valid, so a hidden choice is kept.
  const view = withCustomModels(
    catalogView({ inspection: catalog, sessionModels: input.sessionModels }),
    preferences.customModels,
  )
  const models = knownModels(view)
  const resolved = resolveAgentChoice({
    conversation: { modelId: input.modelId, modeId: input.modeId },
    remembered: remembered.choiceFor(connectionId),
    models,
    connectionEffort: connectionEffort(inspection),
  }).choice
  return { remembered, selectedConnection, own, catalog, inspection, view, models, resolved }
}
