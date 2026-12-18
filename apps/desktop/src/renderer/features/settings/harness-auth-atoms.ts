import type {
  HarnessAuthCancelInput,
  HarnessAuthCompleteInput,
  HarnessAuthInstanceInput,
  HarnessAuthRespondInput,
  HarnessAuthStartInput,
  HarnessAuthState,
} from '@watchtower/shared/schemas/harness-auth'
import * as Effect from 'effect/Effect'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { runHarnessCommand } from '@/renderer/features/settings/harness-command'
import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'

export const harnessAuthKey = (request: HarnessAuthInstanceInput) => `harness-auth:${request.instanceId}`

export function createHarnessAuthAtoms(client: typeof ApplicationClient = ApplicationClient) {
  /** The sign-in state of one Harness Instance. */
  const stateSlot = createRpcQuerySlot({
    key: harnessAuthKey,
    query: (request: HarnessAuthInstanceInput, selectionId) =>
      client.query('harnessAuth:state', request, { serializationKey: selectionId }),
  })
  const refresh = (registry: AtomRegistry.AtomRegistry) => registry.set(stateSlot.refreshAtom, undefined)

  const startHarnessAuth = (registry: AtomRegistry.AtomRegistry, request: HarnessAuthStartInput) =>
    runHarnessCommand(
      registry,
      client,
      request,
      payload => Effect.flatMap(client, rpc => rpc('harnessAuth:start', payload)),
      refresh,
    )
  /** Answers the current interaction. Credentials travel only on this request and are never returned. */
  const respondHarnessAuth = (registry: AtomRegistry.AtomRegistry, request: HarnessAuthRespondInput) =>
    runHarnessCommand(
      registry,
      client,
      request,
      payload => Effect.flatMap(client, rpc => rpc('harnessAuth:respond', payload)),
      refresh,
    )
  const completeHarnessAuth = (registry: AtomRegistry.AtomRegistry, request: HarnessAuthCompleteInput) =>
    runHarnessCommand(
      registry,
      client,
      request,
      payload => Effect.flatMap(client, rpc => rpc('harnessAuth:complete', payload)),
      refresh,
    )
  const cancelHarnessAuth = (registry: AtomRegistry.AtomRegistry, request: HarnessAuthCancelInput) =>
    runHarnessCommand(
      registry,
      client,
      request,
      payload => Effect.flatMap(client, rpc => rpc('harnessAuth:cancel', payload)),
      refresh,
    )
  const logoutHarnessAuth = (registry: AtomRegistry.AtomRegistry, request: HarnessAuthInstanceInput) =>
    runHarnessCommand(
      registry,
      client,
      request,
      payload => Effect.flatMap(client, rpc => rpc('harnessAuth:logout', payload)),
      refresh,
    )

  /** Written by the app lifecycle on `HarnessAuthChanged`; re-reads the state query. */
  const harnessAuthChangedAtom = Atom.writable(
    get => get(stateSlot.resultAtom),
    (context, _state: HarnessAuthState) => context.set(stateSlot.refreshAtom, undefined),
  )

  return {
    stateSlot,
    startHarnessAuth,
    respondHarnessAuth,
    completeHarnessAuth,
    cancelHarnessAuth,
    logoutHarnessAuth,
    harnessAuthChangedAtom,
  }
}

const defaultHarnessAuthAtoms = createHarnessAuthAtoms()

export const {
  stateSlot: harnessAuthStateSlot,
  startHarnessAuth,
  respondHarnessAuth,
  completeHarnessAuth,
  cancelHarnessAuth,
  logoutHarnessAuth,
  harnessAuthChangedAtom,
} = defaultHarnessAuthAtoms
