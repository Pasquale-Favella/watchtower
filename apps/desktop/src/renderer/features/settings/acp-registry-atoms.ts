import type {
  AcpRegistryPrepareInput,
  AcpRegistrySearchInput,
  AcpRegistryUninstallInput,
} from '@watchtower/shared/schemas/acp-registry'
import * as Effect from 'effect/Effect'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { runHarnessCommand } from '@/renderer/features/settings/harness-command'
import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'

/** Identity of one search; the wizard debounces the query before selecting it. */
export const acpRegistrySearchKey = (request: AcpRegistrySearchInput) =>
  `acp-registry:${request.limit ?? ''}:${request.query.trim().toLowerCase()}`

export function createAcpRegistryAtoms(client: typeof ApplicationClient = ApplicationClient) {
  /** ACP Registry search results. Main fetches the index on the first search and reuses it for five minutes. */
  const searchSlot = createRpcQuerySlot({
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

  return { searchSlot, prepareAcpAgent, uninstallAcpAgent }
}

const defaultAcpRegistryAtoms = createAcpRegistryAtoms()

export const { searchSlot: acpRegistrySearchSlot, prepareAcpAgent, uninstallAcpAgent } = defaultAcpRegistryAtoms
