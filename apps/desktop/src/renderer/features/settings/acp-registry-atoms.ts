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

/** The wizard debounces the query before selecting it. */
export const acpRegistrySearchKey = (request: AcpRegistrySearchInput) =>
  `acp-registry:${request.limit ?? ''}:${request.query.trim().toLowerCase()}`

export function createAcpRegistryAtoms(client: typeof ApplicationClient = ApplicationClient) {
  /** Main reuses the fetched index for five minutes. */
  const searchSlot = createRpcQuerySlot({
    key: acpRegistrySearchKey,
    query: (request: AcpRegistrySearchInput, selectionId) =>
      client.query('acpRegistry:search', request, { serializationKey: selectionId }),
  })

  /** Runs only on an explicit click: it downloads into the managed prefix. */
  const prepareAcpAgent = (registry: AtomRegistry.AtomRegistry, request: AcpRegistryPrepareInput) =>
    runHarnessCommand(registry, client, request, payload =>
      Effect.flatMap(client, rpc => rpc('acpRegistry:prepare', payload)),
    )

  const uninstallAcpAgent = (registry: AtomRegistry.AtomRegistry, request: AcpRegistryUninstallInput) =>
    runHarnessCommand(registry, client, request, payload =>
      Effect.flatMap(client, rpc => rpc('acpRegistry:uninstall', payload)),
    )

  return { searchSlot, prepareAcpAgent, uninstallAcpAgent }
}

const defaultAcpRegistryAtoms = createAcpRegistryAtoms()

export const { searchSlot: acpRegistrySearchSlot, prepareAcpAgent, uninstallAcpAgent } = defaultAcpRegistryAtoms
