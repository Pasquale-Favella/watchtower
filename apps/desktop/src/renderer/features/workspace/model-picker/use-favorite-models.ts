import { useAtomValue } from '@effect/atom-react'
import type { WorkspaceConnection } from '@watchtower/shared/schemas/workspace-connections'
import * as Atom from 'effect/reactivity/Atom'
import { useMemo } from 'react'

import { remoteOf } from '@/renderer/platform/hooks/use-remote-query.js'
import { remoteData } from '@/renderer/platform/lib/remote.js'

import { connectionInspectionAtom } from '../connections/connection-atoms.js'
import type { WorkspaceConnectionCatalog } from '../connections/connection-hooks.js'
import { catalogView, connectionEffort, type ModelChoice } from './catalog.js'
import { type CatalogReading, type FavoriteModel, favoriteModels, favoritesPending } from './favorites.js'
import { useHarnessSettingsView } from './harness-preferences-hooks.js'

const SEPARATOR = '\x00'

/** The inspection of every listed connection, read together. Each is the one the rail already shares for the session. */
const inspectionsAtom = Atom.family((key: string) =>
  Atom.readable(get =>
    key === ''
      ? []
      : key
          .split(SEPARATOR)
          .map(connectionId => [connectionId, remoteOf(get(connectionInspectionAtom(connectionId)))] as const),
  ),
)

/**
 * The favourite models of every connection for the picker's Favorites view. The active connection reads its merged
 * catalog (parent-held session facts included), every other one its shared inspection. Favourites live in the Harness
 * Settings, per Harness Instance, so a star in the picker or in Settings > Providers shows here at once.
 */
export function useFavoriteModels(input: {
  readonly connections: readonly WorkspaceConnection[]
  readonly activeConnectionId: string
  readonly activeCatalog: Pick<WorkspaceConnectionCatalog, 'inspection'>
  readonly sessionModels: readonly ModelChoice[] | undefined
  readonly lockedConnectionId: string | undefined
}): { readonly entries: readonly FavoriteModel[]; readonly pending: boolean } {
  const { connections, activeConnectionId, activeCatalog, sessionModels, lockedConnectionId } = input
  const settings = useHarnessSettingsView()
  const inspections = useAtomValue(
    inspectionsAtom(connections.map(connection => connection.connectionId).join(SEPARATOR)),
  )
  const activeInspection = activeCatalog.inspection
  return useMemo(() => {
    const byConnection = new Map(inspections)
    const readingOf = (connectionId: string): CatalogReading | undefined => {
      const own = connectionId === activeConnectionId
      const inspection = own ? activeInspection : byConnection.get(connectionId)
      if (!inspection) return undefined
      return {
        view: catalogView({ inspection, sessionModels: own ? sessionModels : undefined }),
        connectionEffort: connectionEffort(remoteData(inspection)),
      }
    }
    const scope = { connections, settings, readingOf, lockedConnectionId }
    return { entries: favoriteModels(scope), pending: favoritesPending(scope) }
  }, [inspections, connections, settings, activeConnectionId, activeInspection, sessionModels, lockedConnectionId])
}
