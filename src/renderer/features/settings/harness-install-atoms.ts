import * as Effect from 'effect/Effect'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { runHarnessCommand } from '@/renderer/features/settings/harness-command'
import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'
import type {
  HarnessInstallCancelInput,
  HarnessInstallDriverInput,
  HarnessInstallState,
} from '@/shared/schemas/harness-install.js'

export const harnessInstallKey = (request: HarnessInstallDriverInput) => `harness-install:${request.driver}`

export function createHarnessInstallAtoms(client: typeof ApplicationClient = ApplicationClient) {
  /** The Managed Runtime install state of one driver. */
  const stateQuery = createRpcQuerySlot({
    key: harnessInstallKey,
    query: (request: HarnessInstallDriverInput, selectionId) =>
      client.query('harnessInstall:state', request, { serializationKey: selectionId }),
  })
  const refresh = (registry: AtomRegistry.AtomRegistry) => registry.set(stateQuery.refreshAtom, undefined)

  const startHarnessInstall = (registry: AtomRegistry.AtomRegistry, request: HarnessInstallDriverInput) =>
    runHarnessCommand(
      registry,
      client,
      request,
      payload => Effect.flatMap(client, rpc => rpc('harnessInstall:start', payload)),
      refresh,
    )
  const cancelHarnessInstall = (registry: AtomRegistry.AtomRegistry, request: HarnessInstallCancelInput) =>
    runHarnessCommand(
      registry,
      client,
      request,
      payload => Effect.flatMap(client, rpc => rpc('harnessInstall:cancel', payload)),
      refresh,
    )
  const removeHarnessInstall = (registry: AtomRegistry.AtomRegistry, request: HarnessInstallDriverInput) =>
    runHarnessCommand(
      registry,
      client,
      request,
      payload => Effect.flatMap(client, rpc => rpc('harnessInstall:remove', payload)),
      refresh,
    )

  /** Written by the app lifecycle on `HarnessInstallChanged`; re-reads the state query. */
  const harnessInstallChangedAtom = Atom.writable(
    get => get(stateQuery.resultAtom),
    (context, _state: HarnessInstallState) => context.set(stateQuery.refreshAtom, undefined),
  )

  return { stateQuery, startHarnessInstall, cancelHarnessInstall, removeHarnessInstall, harnessInstallChangedAtom }
}

const defaultHarnessInstallAtoms = createHarnessInstallAtoms()

export const {
  stateQuery: harnessInstallStateQuery,
  startHarnessInstall,
  cancelHarnessInstall,
  removeHarnessInstall,
  harnessInstallChangedAtom,
} = defaultHarnessInstallAtoms
