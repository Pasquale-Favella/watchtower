import type { HarnessSettingsView } from '@watchtower/shared/schemas/harness-settings'
import type { WorkspaceConnection } from '@watchtower/shared/schemas/workspace-connections'

import type { AgentChoice } from './agent-preferences.js'
import { type CatalogView, type EffortChoice, knownModels, type ModelChoice } from './catalog.js'
import { type ConnectionIdentity, connectionIdentity, connectionInstanceId } from './connection-identity.js'
import { selectHarnessModelPreferences } from './harness-preferences-hooks.js'
import { withCustomModels, withModelPreferences } from './model-preferences.js'
import { rankModelRows } from './search.js'
import { AGENT_DEFAULT, modeForModelCommit, resolveAgentChoice } from './selection.js'

export interface CatalogReading {
  readonly view: CatalogView
  readonly connectionEffort: readonly EffortChoice[] | null
}

export interface FavoriteModel {
  readonly key: string
  readonly connection: WorkspaceConnection
  readonly instanceId: string
  readonly identity: ConnectionIdentity
  readonly model: ModelChoice
  /** Null while unknown. A selection validates against these. */
  readonly models: readonly ModelChoice[] | null
  readonly connectionEffort: readonly EffortChoice[] | null
}

export function favoriteKey(instanceId: string, modelId: string): string {
  return `${instanceId}\x00${modelId}`
}

/** Only the locked connection in a locked Conversation. */
function connectionsInScope(
  connections: readonly WorkspaceConnection[],
  lockedConnectionId: string | undefined,
): readonly WorkspaceConnection[] {
  return lockedConnectionId === undefined
    ? connections
    : connections.filter(connection => connection.connectionId === lockedConnectionId)
}

/** Judged from the preferences alone, so the picker can decide at once whether to open on Favorites. */
export function hasFavoriteModels(input: {
  readonly connections: readonly WorkspaceConnection[]
  readonly settings: HarnessSettingsView | null
  readonly lockedConnectionId?: string | undefined
}): boolean {
  return connectionsInScope(input.connections, input.lockedConnectionId).some(
    connection => selectHarnessModelPreferences(input.settings, connectionInstanceId(connection)).favorites.length > 0,
  )
}

/**
 * In rail order, then in each connection's own model order. Hidden models and favourites no longer listed are left out.
 */
export function favoriteModels(input: {
  readonly connections: readonly WorkspaceConnection[]
  readonly settings: HarnessSettingsView | null
  /** Undefined while nothing is known about the connection. */
  readonly readingOf: (connectionId: string) => CatalogReading | undefined
  readonly lockedConnectionId?: string | undefined
}): FavoriteModel[] {
  const entries: FavoriteModel[] = []
  for (const connection of connectionsInScope(input.connections, input.lockedConnectionId)) {
    const instanceId = connectionInstanceId(connection)
    const preferences = selectHarnessModelPreferences(input.settings, instanceId)
    const reading = input.readingOf(connection.connectionId)
    if (preferences.favorites.length === 0 || !reading) continue
    const shown = withModelPreferences(reading.view, preferences, null)
    if (shown.kind !== 'listed' && shown.kind !== 'session') continue
    const models = knownModels(withCustomModels(reading.view, preferences.customModels))
    const identity = connectionIdentity(input.settings, connection)
    for (const model of shown.models) {
      if (model.isFavorite !== true) continue
      entries.push({
        key: favoriteKey(instanceId, model.id),
        connection,
        instanceId,
        identity,
        model,
        models,
        connectionEffort: reading.connectionEffort,
      })
    }
  }
  return entries
}

/** Lets the view show loading instead of its empty state. */
export function favoritesPending(input: {
  readonly connections: readonly WorkspaceConnection[]
  readonly settings: HarnessSettingsView | null
  readonly readingOf: (connectionId: string) => CatalogReading | undefined
  readonly lockedConnectionId?: string | undefined
}): boolean {
  return connectionsInScope(input.connections, input.lockedConnectionId).some(connection => {
    if (selectHarnessModelPreferences(input.settings, connectionInstanceId(connection)).favorites.length === 0) {
      return false
    }
    const reading = input.readingOf(connection.connectionId)
    return !reading || reading.view.kind === 'loading'
  })
}

/** Every token must match the model's name or id, or its agent's name. */
export function searchFavoriteModels(entries: readonly FavoriteModel[], query: string): FavoriteModel[] {
  return rankModelRows(
    entries.map(entry => ({ id: entry.model.id, label: `${entry.model.label} ${entry.identity.label}`, entry })),
    query,
  ).map(row => row.entry)
}

/**
 * The active connection resets effort, because a new model starts without one. Another connection keeps its remembered
 * effort when the model offers it.
 */
export function favoriteCommitMode(input: {
  readonly favorite: FavoriteModel
  readonly activeConnectionId: string
  readonly remembered: AgentChoice | undefined
}): string {
  const { favorite } = input
  const previewIsActive = favorite.connection.connectionId === input.activeConnectionId
  const rememberedMode = previewIsActive
    ? ''
    : resolveAgentChoice({
        conversation: AGENT_DEFAULT,
        remembered: input.remembered,
        models: favorite.models,
        connectionEffort: favorite.connectionEffort,
      }).choice.modeId
  return modeForModelCommit({
    previewIsActive,
    modelId: favorite.model.id,
    modeId: rememberedMode,
    models: favorite.models,
    connectionEffort: favorite.connectionEffort,
  })
}
