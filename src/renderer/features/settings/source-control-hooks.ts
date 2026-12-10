import { RegistryContext, useAtomSet } from '@effect/atom-react'
import { useContext, useEffect } from 'react'

import { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'
import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query.js'
import { useRemoteQuery } from '@/renderer/platform/hooks/use-remote-query.js'
import type { SourceControlSettingsMutation } from '@/shared/schemas/source-control-settings.js'

export type { SourceControlSettingsCommandResult } from './source-control-atoms.js'

import {
  SOURCE_CONTROL_SETTINGS_REQUEST,
  sourceControlSettingsKey,
  sourceControlSettingsQuery,
  updateSourceControlSettings,
} from './source-control-atoms.js'

const REQUEST = {}
const key = () => 'source-control-discovery'
const discovery = createRpcQuerySlot({
  key,
  query: (_: typeof REQUEST, serializationKey: string) =>
    ApplicationClient.query('sourceControl:discover', {}, { serializationKey }),
})

/**
 * What Git and the forge CLIs report on this computer. It is read when the pane opens and again whenever the window
 * regains focus, since the tools change outside the application; there is no polling.
 */
export function useSourceControlDiscovery() {
  const query = useRemoteQuery(discovery, REQUEST, key)
  const refresh = useAtomSet(discovery.refreshAtom)
  useEffect(() => {
    const rescan = () => refresh(undefined)
    rescan()
    window.addEventListener('focus', rescan)
    return () => window.removeEventListener('focus', rescan)
  }, [refresh])
  return { ...query, rescan: () => refresh(undefined) }
}

/** The main-owned source control settings and the command that changes them. */
export function useSourceControlSettings() {
  const registry = useContext(RegistryContext)
  const query = useRemoteQuery(sourceControlSettingsQuery, SOURCE_CONTROL_SETTINGS_REQUEST, sourceControlSettingsKey)
  return {
    ...query,
    update: (mutation: SourceControlSettingsMutation) => updateSourceControlSettings(registry, mutation),
  }
}
