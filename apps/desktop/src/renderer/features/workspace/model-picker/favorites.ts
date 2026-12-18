import type { HarnessSettingsView } from '@watchtower/shared/schemas/harness-settings'
import type { WorkspaceConnection } from '@watchtower/shared/schemas/workspace-connections'

import type { AgentChoice } from './agent-preferences.js'
import { type CatalogView, type EffortChoice, knownModels, type ModelChoice } from './catalog.js'
import { type ConnectionIdentity, connectionIdentity, connectionInstanceId } from './connection-identity.js'
import { selectHarnessModelPreferences } from './harness-preferences-hooks.js'
import { withCustomModels, withModelPreferences } from './model-preferences.js'
import { rankModelRows } from './search.js'
import { AGENT_DEFAULT, modeForModelCommit, resolveAgentChoice } from './selection.js'

/** What one connection's catalog offers: the list the picker can show and its connection-level effort. */
export interface CatalogReading {
  readonly view: CatalogView
  readonly connectionEffort: readonly EffortChoice[] | null
}

/** One starred model, with the connection that runs it. The Favorites view lists these across connections. */
export interface FavoriteModel {
  /** Unique across the view: the Harness Instance and the model slug. */
  readonly key: string
  readonly connection: WorkspaceConnection
  readonly instanceId: string
  readonly identity: ConnectionIdentity
  readonly model: ModelChoice
  /** The connection's models a selection validates against, or null while they are unknown. */
  readonly models: readonly ModelChoice[] | null
  readonly connectionEffort: readonly EffortChoice[] | null
}

export function favoriteKey(instanceId: string, modelId: string): string {
  return `${instanceId}\x00${modelId}`
}

/** The connections whose favourites the view lists: all of them, or only the locked one in a locked Conversation. */
function connectionsInScope(
  connections: readonly WorkspaceConnection[],
  lockedConnectionId: string | undefined,
): readonly WorkspaceConnection[] {
  return lockedConnectionId === undefined
    ? connections
    : connections.filter(connection => connection.connectionId === lockedConnectionId)
}

/** Whether any connection in scope has a starred model, judged from the preferences alone (no catalog needed), so the
 *  picker can decide at once whether to open on Favorites. */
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
 * Starred models of every connection in scope, in rail order and then in each connection's own model order. Hidden
 * models are left out and a favourite the connection no longer lists is not shown. A custom model can be starred.
 */
export function favoriteModels(input: {
  readonly connections: readonly WorkspaceConnection[]
  readonly settings: HarnessSettingsView | null
  /** The catalog of one connection, or undefined while nothing is known about it. */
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

/** True while a connection with favourites is still being read, so the view shows loading, not its empty state. */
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

/** Favourites matching a query of whitespace tokens, each found in the model's name or id or in its agent's name. */
export function searchFavoriteModels(entries: readonly FavoriteModel[], query: string): FavoriteModel[] {
  return rankModelRows(
    entries.map(entry => ({ id: entry.model.id, label: `${entry.model.label} ${entry.identity.label}`, entry })),
    query,
  ).map(row => row.entry)
}

/**
 * The effort a picked favourite commits with. The active connection resets it (a new model starts without one). Another
 * connection keeps its remembered effort when the model offers it, as a pick from its own list does.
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
