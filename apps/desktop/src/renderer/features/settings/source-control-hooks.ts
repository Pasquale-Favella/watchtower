import { RegistryContext, useAtomSet } from '@effect/atom-react'
import type { SourceControlSettingsMutation } from '@watchtower/shared/schemas/source-control-settings'
import { useContext, useEffect } from 'react'

import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query.js'
import { useRemote } from '@/renderer/platform/hooks/use-remote-query.js'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'

export type { SourceControlSettingsCommandResult } from './source-control-atoms.js'

import {
  SOURCE_CONTROL_SETTINGS_REQUEST,
  sourceControlSettingsKey,
  sourceControlSettingsSlot,
  updateSourceControlSettings,
} from './source-control-atoms.js'

const REQUEST = {}
const key = () => 'source-control-discovery'
const discoverySlot = createRpcQuerySlot({
  key,
  query: (_: typeof REQUEST, serializationKey: string) =>
    ApplicationClient.query('sourceControl:discover', {}, { serializationKey }),
})

/** Read on open and when the window regains focus, since these tools change outside the app; there is no polling. */
export function useSourceControlDiscovery() {
  const remote = useRemote(discoverySlot, REQUEST, undefined, key)
  const refresh = useAtomSet(discoverySlot.refreshAtom)
  useEffect(() => {
    const rescan = () => refresh(undefined)
    rescan()
    window.addEventListener('focus', rescan)
    return () => window.removeEventListener('focus', rescan)
  }, [refresh])
  return { remote, rescan: () => refresh(undefined) }
}

export function useSourceControlSettings() {
  const registry = useContext(RegistryContext)
  const remote = useRemote(
    sourceControlSettingsSlot,
    SOURCE_CONTROL_SETTINGS_REQUEST,
    undefined,
    sourceControlSettingsKey,
  )
  return {
    remote,
    update: (mutation: SourceControlSettingsMutation) => updateSourceControlSettings(registry, mutation),
  }
}
