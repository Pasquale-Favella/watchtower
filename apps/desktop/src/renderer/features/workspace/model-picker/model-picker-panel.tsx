import type { WorkspaceConnection } from '@watchtower/shared/schemas/workspace-connections'
import { type ReactNode, type RefObject, useRef, useState } from 'react'

import { remoteData } from '@/renderer/platform/lib/remote.js'

import { useWorkspaceConnectionCatalog, type WorkspaceConnectionCatalog } from '../connections/connection-hooks.js'
import type { AgentChoice } from './agent-preferences.js'
import { agentSetupState } from './agent-setup-state.js'
import { AgentSetupWelcome } from './agent-setup-welcome.js'
import {
  catalogView,
  connectionDetail,
  connectionEffort,
  connectionStatus,
  knownModels,
  type ModelChoice,
} from './catalog.js'
import { connectionInstanceId } from './connection-identity.js'
import { ConnectionRail } from './connection-rail.js'
import { favoriteCommitMode, hasFavoriteModels } from './favorites.js'
import { FavoritesList } from './favorites-list.js'
import {
  useHarnessModelPreferences,
  useHarnessSettingsView,
  useToggleFavoriteModel,
} from './harness-preferences-hooks.js'
import { ModelList } from './model-list.js'
import { withCustomModels, withModelPreferences } from './model-preferences.js'
import { PreviewOptionsColumn } from './preview-options-column.js'
import { AGENT_DEFAULT, modeForModelCommit, resolveAgentChoice } from './selection.js'
import { useFavoriteModels } from './use-favorite-models.js'

/** Body of the agent picker popover. Preview, search and highlight are local to one opening. */
export function ModelPickerPanel({
  connections,
  activeConnectionId,
  activeCatalog,
  activeChoice,
  sessionModels,
  lockedConnectionId,
  rememberedFor,
  onCommit,
  configValues,
  onModeChange,
  onConfigValueChange,
  onClose,
  searchRef,
  footer,
  initialQuery = '',
}: {
  readonly initialQuery?: string
  readonly connections: readonly WorkspaceConnection[]
  readonly activeConnectionId: string
  /** The selected connection's catalog, already merged with any parent-held session facts. */
  readonly activeCatalog: WorkspaceConnectionCatalog
  readonly activeChoice: AgentChoice
  readonly sessionModels: readonly ModelChoice[] | undefined
  readonly lockedConnectionId: string | undefined
  readonly rememberedFor: (connectionId: string) => AgentChoice | undefined
  readonly onCommit: (connectionId: string, modelId: string, modeId: string) => void
  readonly configValues: Readonly<Record<string, string>>
  readonly onModeChange: (connectionId: string, modeId: string) => void
  readonly onConfigValueChange: (connectionId: string, id: string, value: string) => void
  readonly onClose: () => void
  readonly searchRef?: RefObject<HTMLInputElement | null>
  readonly footer?: ReactNode
}) {
  const settings = useHarnessSettingsView()
  const [draftId, setDraftId] = useState<string | null>(null)
  // The picker opens on Favorites when there are starred models to pick, unless it was opened to search by name.
  const [favoritesOpen, setFavoritesOpen] = useState(
    () => initialQuery === '' && hasFavoriteModels({ connections, settings, lockedConnectionId }),
  )
  const [query, setQuery] = useState(initialQuery)
  const [highlightedId, setHighlightedId] = useState<string | null>(null)
  const railRef = useRef<HTMLDivElement>(null)
  const ownInputRef = useRef<HTMLInputElement>(null)
  const inputRef = searchRef ?? ownInputRef

  const previewId = draftId ?? activeConnectionId
  const previewConnectionInfo = connections.find(connection => connection.connectionId === previewId)
  const previewIsActive = previewId === activeConnectionId
  // Only a previewed connection is inspected here, and only while this popover is open.
  const previewed = useWorkspaceConnectionCatalog(previewId)
  const catalog = previewIsActive ? activeCatalog : previewed
  const previewInspection = remoteData(catalog.inspection)
  const previewInstanceId = previewConnectionInfo ? connectionInstanceId(previewConnectionInfo) : null
  const preferences = useHarnessModelPreferences(previewInstanceId)
  const favorites = useToggleFavoriteModel()
  const favoriteModels = useFavoriteModels({
    connections,
    activeConnectionId,
    activeCatalog,
    sessionModels,
    lockedConnectionId,
  })
  const liveView = catalogView({
    inspection: catalog.inspection,
    sessionModels: previewIsActive ? sessionModels : undefined,
  })
  // Selections validate against live plus custom models. Hidden models stay valid, so a hidden choice is kept.
  const view = withCustomModels(liveView, preferences.customModels)
  const previewChoice = previewIsActive
    ? activeChoice
    : resolveAgentChoice({
        conversation: AGENT_DEFAULT,
        remembered: rememberedFor(previewId),
        models: knownModels(view),
        connectionEffort: connectionEffort(previewInspection),
      }).choice
  const checkedId = previewChoice.modelId
  // The list drops hidden models unless one is the current selection, orders them and marks favourites.
  const listView = withModelPreferences(liveView, preferences, checkedId)
  const setupState = agentSetupState({
    connectionCount: connections.length,
    settings,
    selectionUnavailable:
      activeConnectionId !== '' && !connections.some(item => item.connectionId === activeConnectionId),
    locked: lockedConnectionId !== undefined,
  })
  const showingFavorites = favoritesOpen && connections.length > 0
  // The favourite the Conversation uses now, when it is starred.
  const checkedFavoriteKey =
    favoriteModels.entries.find(
      entry => entry.connection.connectionId === activeConnectionId && entry.model.id === activeChoice.modelId,
    )?.key ?? null
  const previewConfigValues = previewIsActive ? configValues : (rememberedFor(previewId)?.configValues ?? {})

  function previewConnection(connectionId: string) {
    setDraftId(connectionId)
    setFavoritesOpen(false)
    setQuery('')
    setHighlightedId(null)
  }

  function showFavorites() {
    setFavoritesOpen(true)
    setQuery('')
    setHighlightedId(null)
  }

  /** Chooses the favourite's agent and model together, then shows that agent's list with its effort options. */
  function commitFavorite(key: string): void {
    const favorite = favoriteModels.entries.find(entry => entry.key === key)
    if (!favorite) return
    const { connectionId } = favorite.connection
    const modeId = favoriteCommitMode({ favorite, activeConnectionId, remembered: rememberedFor(connectionId) })
    setDraftId(connectionId)
    setFavoritesOpen(false)
    setQuery('')
    setHighlightedId(null)
    onCommit(connectionId, favorite.model.id, modeId)
  }

  function changeMode(modeId: string): void {
    onModeChange(previewId, modeId)
  }

  function changeConfigValue(id: string, value: string): void {
    onConfigValueChange(previewId, id, value)
  }

  function commitModel(modelId: string): void {
    const modeId = modeForModelCommit({
      previewIsActive,
      modelId,
      modeId: previewChoice.modeId,
      models: knownModels(view),
      connectionEffort: connectionEffort(previewInspection),
    })
    onCommit(previewId, modelId, modeId)
  }

  return (
    <div className="flex max-h-(--available-height) flex-col">
      <div className="flex h-[320px] min-h-0 overflow-hidden">
        <ConnectionRail
          railRef={railRef}
          connections={connections}
          previewId={previewId}
          favoritesSelected={showingFavorites}
          lockedId={lockedConnectionId}
          readingOf={connectionId => (connectionId === activeConnectionId ? activeCatalog : undefined)}
          onPreview={previewConnection}
          onShowFavorites={showFavorites}
          onLeaveRail={() => inputRef.current?.focus()}
        />
        {showingFavorites ? (
          <FavoritesList
            inputRef={inputRef}
            entries={favoriteModels.entries}
            pending={favoriteModels.pending}
            query={query}
            onQueryChange={value => {
              setQuery(value)
              setHighlightedId(null)
            }}
            checkedKey={checkedFavoriteKey}
            highlightedKey={highlightedId}
            onHighlight={setHighlightedId}
            onPick={commitFavorite}
            onToggleFavorite={favorites.toggle}
            favoritePending={favorites.pending}
            onClose={onClose}
            onLeaveSearch={() => railRef.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()}
          />
        ) : previewConnectionInfo ? (
          <ModelList
            inputRef={inputRef}
            view={listView}
            query={query}
            onQueryChange={value => {
              setQuery(value)
              setHighlightedId(null)
            }}
            checkedId={checkedId}
            highlightedId={highlightedId}
            onHighlight={setHighlightedId}
            onPick={commitModel}
            onRetry={catalog.retry}
            onToggleFavorite={slug => previewInstanceId && favorites.toggle(previewInstanceId, slug)}
            favoritePending={favorites.pending}
            notice={
              connectionStatus(catalog) === 'pending'
                ? null
                : {
                    tone: connectionStatus(catalog) === 'ready' ? 'info' : 'attention',
                    text: connectionDetail(catalog),
                  }
            }
            onClose={onClose}
            onLeaveSearch={() => railRef.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()}
          />
        ) : (
          <AgentSetupWelcome state={setupState} onClose={onClose} />
        )}
        {!showingFavorites && previewConnectionInfo && (
          <PreviewOptionsColumn
            view={view}
            inspection={previewInspection}
            modelId={previewChoice.modelId}
            modeId={previewChoice.modeId}
            configValues={previewConfigValues}
            onModeChange={changeMode}
            onConfigValueChange={changeConfigValue}
            onLeave={() => inputRef.current?.focus()}
          />
        )}
      </div>
      {(showingFavorites || previewConnectionInfo) && footer}
    </div>
  )
}
