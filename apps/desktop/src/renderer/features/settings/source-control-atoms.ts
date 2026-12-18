import type { SourceControlSettingsRpcError } from '@watchtower/shared/rpc/source-control'
import type {
  SourceControlSettingsMutation,
  SourceControlSettingsView,
} from '@watchtower/shared/schemas/source-control-settings'
import * as Effect from 'effect/Effect'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { RpcClientError } from 'effect/rpc/RpcClientError'

import { runIsolatedCommand } from '@/renderer/platform/atoms/rpc-command'
import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'

export const SOURCE_CONTROL_SETTINGS_REQUEST = {}
export const sourceControlSettingsKey = () => 'source-control-settings'

export type SourceControlSettingsCommandResult =
  { readonly ok: true; readonly settings: SourceControlSettingsView } | { readonly ok: false; readonly message: string }

const failureMessage = (error: SourceControlSettingsRpcError | RpcClientError): string =>
  error instanceof RpcClientError ? 'Application connection unavailable. Reconnecting.' : error.message

export function createSourceControlSettingsAtoms(client: typeof ApplicationClient = ApplicationClient) {
  const settingsSlot = createRpcQuerySlot({
    key: sourceControlSettingsKey,
    query: (_request: typeof SOURCE_CONTROL_SETTINGS_REQUEST, selectionId) =>
      client.query('sourceControl:settings', undefined, { serializationKey: selectionId }),
  })

  /** Writes one change and refreshes the settings view. Each concurrent write resolves with its own result. */
  const updateSourceControlSettings = (
    registry: AtomRegistry.AtomRegistry,
    mutation: SourceControlSettingsMutation,
  ): Promise<SourceControlSettingsCommandResult> =>
    runIsolatedCommand(
      registry,
      () =>
        client.runtime.fn<SourceControlSettingsMutation>()((request, get) =>
          Effect.gen(function* () {
            const result = yield* Effect.result(
              Effect.flatMap(client, rpc => rpc('sourceControl:updateSettings', request)),
            )
            if (result._tag === 'Failure')
              return { ok: false, message: failureMessage(result.failure) } satisfies SourceControlSettingsCommandResult
            get.registry.set(settingsSlot.refreshAtom, undefined)
            return { ok: true, settings: result.success } satisfies SourceControlSettingsCommandResult
          }),
        ),
      mutation,
    )

  return { settingsSlot, updateSourceControlSettings }
}

export const { settingsSlot: sourceControlSettingsSlot, updateSourceControlSettings } =
  createSourceControlSettingsAtoms()
