import * as Effect from 'effect/Effect'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { runHarnessCommand } from '@/renderer/features/settings/harness-command'
import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'
import type {
  AcpRegistryPrepareInput,
  AcpRegistrySearchInput,
  AcpRegistryUninstallInput,
} from '@/shared/schemas/acp-registry.js'

/** Identity of one search; the wizard debounces the query before selecting it. */
export const acpRegistrySearchKey = (request: AcpRegistrySearchInput) =>
  `acp-registry:${request.limit ?? ''}:${request.query.trim().toLowerCase()}`

export function createAcpRegistryAtoms(client: typeof ApplicationClient = ApplicationClient) {
  /** ACP Registry search results. Main fetches the index on the first search and reuses it for five minutes. */
  const searchQuery = createRpcQuerySlot({
    key: acpRegistrySearchKey,
    query: (request: AcpRegistrySearchInput, selectionId) =>
      client.query('acpRegistry:search', request, { serializationKey: selectionId }),
  })

  /** Downloads or installs a registry agent into the managed prefix (explicit click). */
  const prepareAcpAgent = (registry: AtomRegistry.AtomRegistry, request: AcpRegistryPrepareInput) =>
    runHarnessCommand(registry, client, request, payload =>
      Effect.flatMap(client, rpc => rpc('acpRegistry:prepare', payload)),
    )

  /** Removes a registry agent's managed files. */
  const uninstallAcpAgent = (registry: AtomRegistry.AtomRegistry, request: AcpRegistryUninstallInput) =>
    runHarnessCommand(registry, client, request, payload =>
      Effect.flatMap(client, rpc => rpc('acpRegistry:uninstall', payload)),
    )

  return { searchQuery, prepareAcpAgent, uninstallAcpAgent }
}

const defaultAcpRegistryAtoms = createAcpRegistryAtoms()

export const { searchQuery: acpRegistrySearchQuery, prepareAcpAgent, uninstallAcpAgent } = defaultAcpRegistryAtoms
