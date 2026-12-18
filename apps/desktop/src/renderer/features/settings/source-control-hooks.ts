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

/**
 * What Git and the forge CLIs report on this computer. It is read when the pane opens and again whenever the window
 * regains focus, since the tools change outside the application; there is no polling.
 */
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

/** The main-owned source control settings and the command that changes them. */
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
