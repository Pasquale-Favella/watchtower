import { useAtomValue } from '@effect/atom-react'
import * as Atom from 'effect/reactivity/Atom'
import { useMemo } from 'react'

import type { WorkspaceConnection } from '@/shared/schemas/workspace-connections.js'

import { connectionInspectionAtom } from '../connections/connection-atoms.js'
import type { WorkspaceConnectionCatalog } from '../connections/connection-hooks.js'
import { useHarnessSettingsView } from './harness-preferences-hooks.js'
import { catalogView, connectionEffort, type ModelChoice } from './catalog.js'
import { type CatalogReading, type FavoriteModel, favoriteModels, favoritesPending } from './favorites.js'
import { readInspection } from './inspection-family.js'

const SEPARATOR = '\x00'

/** The inspection of every listed connection, read together. Each is the one the rail already shares for the session. */
const inspectionsAtom = Atom.family((key: string) =>
  Atom.readable(get =>
    key === ''
      ? []
      : key
          .split(SEPARATOR)
          .map(connectionId => [connectionId, readInspection(get(connectionInspectionAtom(connectionId)))] as const),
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
  readonly activeCatalog: Pick<WorkspaceConnectionCatalog, 'inspection' | 'failed'>
  readonly sessionModels: readonly ModelChoice[] | undefined
  readonly lockedConnectionId: string | undefined
}): { readonly entries: readonly FavoriteModel[]; readonly pending: boolean } {
  const { connections, activeConnectionId, activeCatalog, sessionModels, lockedConnectionId } = input
  const settings = useHarnessSettingsView()
  const inspections = useAtomValue(
    inspectionsAtom(connections.map(connection => connection.connectionId).join(SEPARATOR)),
  )
  const { inspection: activeInspection, failed: activeFailed } = activeCatalog
  return useMemo(() => {
    const byConnection = new Map(inspections)
    const readingOf = (connectionId: string): CatalogReading | undefined => {
      const own = connectionId === activeConnectionId
      const reading = own ? { value: activeInspection, failed: activeFailed } : byConnection.get(connectionId)
      if (!reading) return undefined
      return {
        view: catalogView({
          inspection: reading.value,
          failed: reading.failed,
          sessionModels: own ? sessionModels : undefined,
        }),
        connectionEffort: connectionEffort(reading.value),
      }
    }
    const scope = { connections, settings, readingOf, lockedConnectionId }
    return { entries: favoriteModels(scope), pending: favoritesPending(scope) }
  }, [
    inspections,
    connections,
    settings,
    activeConnectionId,
    activeInspection,
    activeFailed,
    sessionModels,
    lockedConnectionId,
  ])
}
