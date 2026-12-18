import type { HarnessSettingsRpcError } from '@watchtower/shared/rpc/harness-settings'
import type { HarnessSettingsMutation, HarnessSettingsView } from '@watchtower/shared/schemas/harness-settings'
import * as Effect from 'effect/Effect'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { RpcClientError } from 'effect/rpc/RpcClientError'

import { runIsolatedCommand } from '@/renderer/platform/atoms/rpc-command'
import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'

export const HARNESS_SETTINGS_REQUEST = {}

export type HarnessSettingsCommandResult =
  { readonly ok: true; readonly settings: HarnessSettingsView } | { readonly ok: false; readonly message: string }
export type HarnessRefreshResult = { readonly ok: true } | { readonly ok: false; readonly message: string }

const failureMessage = (error: HarnessSettingsRpcError | RpcClientError): string =>
  error instanceof RpcClientError ? 'Application connection unavailable. Reconnecting.' : error.message

export function createHarnessSettingsAtoms(client: typeof ApplicationClient = ApplicationClient) {
  const settingsSlot = createRpcQuerySlot({
    key: () => 'harness-settings',
    query: (_request: typeof HARNESS_SETTINGS_REQUEST, selectionId) =>
      client.query('harnessSettings:get', undefined, { serializationKey: selectionId }),
  })

  // Each write calls the RPC client on a private atom (`runIsolatedCommand`): a shared `client.mutation` atom would
  // interrupt a concurrent write, and a shared function atom would hand every concurrent write the same result.
  /** Writes one patch and refreshes the settings view. Concurrent writes each resolve with their own result. */
  const updateHarnessSettings = (registry: AtomRegistry.AtomRegistry, patch: HarnessSettingsMutation) =>
    runIsolatedCommand(
      registry,
      () =>
        client.runtime.fn<HarnessSettingsMutation>()((request, get) =>
          Effect.gen(function* () {
            const result = yield* Effect.result(Effect.flatMap(client, rpc => rpc('harnessSettings:update', request)))
            if (result._tag === 'Failure')
              return { ok: false, message: failureMessage(result.failure) } satisfies HarnessSettingsCommandResult
            get.registry.set(settingsSlot.refreshAtom, undefined)
            return { ok: true, settings: result.success } satisfies HarnessSettingsCommandResult
          }),
        ),
      patch,
    )

  const refreshHarnessesAtom = client.runtime.fn<undefined>()(() =>
    Effect.gen(function* () {
      const result = yield* Effect.result(Effect.flatMap(client, rpc => rpc('harnessSettings:refresh', undefined)))
      if (result._tag === 'Failure')
        return { ok: false, message: failureMessage(result.failure) } satisfies HarnessRefreshResult
      return { ok: true } satisfies HarnessRefreshResult
    }),
  )

  /** Written by the app lifecycle on `HarnessSettingsChanged`; re-reads the settings query. */
  const harnessSettingsChangedAtom = Atom.writable(
    get => get(settingsSlot.resultAtom),
    (context, _settings: HarnessSettingsView) => context.set(settingsSlot.refreshAtom, undefined),
  )

  return { settingsSlot, updateHarnessSettings, refreshHarnessesAtom, harnessSettingsChangedAtom }
}

const defaultHarnessSettingsAtoms = createHarnessSettingsAtoms()

export const {
  settingsSlot: harnessSettingsSlot,
  updateHarnessSettings,
  refreshHarnessesAtom,
  harnessSettingsChangedAtom,
} = defaultHarnessSettingsAtoms
