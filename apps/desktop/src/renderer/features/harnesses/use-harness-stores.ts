import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import type { HarnessInstanceId } from '@watchtower/shared/schemas/harness-drivers'
import type { HarnessSettingsMutation } from '@watchtower/shared/schemas/harness-settings'
import { useCallback, useContext, useEffect } from 'react'

import { pinWindowAtom, useRemote } from '@/renderer/platform/hooks/use-remote-query'

import {
  checkHarnessVersions,
  HARNESS_MAINTENANCE_REQUEST,
  type HarnessMaintenanceCheckRequest,
  harnessMaintenanceSlot,
  updateHarness,
} from './harness-maintenance-atoms'
import { harnessRowsAtom } from './harness-rows-atoms'
import {
  HARNESS_SETTINGS_REQUEST,
  harnessSettingsSlot,
  refreshHarnessesAtom,
  updateHarnessSettings,
} from './harness-settings-atoms'

export function useHarnessSettingsStore() {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, refreshHarnessesAtom)
  }, [registry])
  const update = useCallback((patch: HarnessSettingsMutation) => updateHarnessSettings(registry, patch), [registry])
  const reload = useAtomSet(harnessSettingsSlot.refreshAtom)
  const reloadSettings = useCallback(() => reload(), [reload])
  return {
    settings: useRemote(harnessSettingsSlot, HARNESS_SETTINGS_REQUEST, undefined, () => 'harness-settings'),
    reload: reloadSettings,
    /** Never rejects on RPC failure. Writes may overlap. */
    update,
    refresh: useAtomSet(refreshHarnessesAtom, { mode: 'promise' }),
  }
}

export function useHarnessMaintenanceStore() {
  const registry = useContext(RegistryContext)
  const check = useCallback(
    (request: HarnessMaintenanceCheckRequest) => checkHarnessVersions(registry, request),
    [registry],
  )
  const update = useCallback(
    (request: { readonly instanceId: HarnessInstanceId }) => updateHarness(registry, request),
    [registry],
  )
  return {
    rows: useRemote(harnessMaintenanceSlot, HARNESS_MAINTENANCE_REQUEST, undefined, () => 'harness-maintenance'),
    /** `check({})` checks every detected Harness. */
    check,
    /** Each call resolves with its own result, so several Harnesses can update at once. */
    update,
  }
}

/** Null until the first snapshot. */
export function useHarnessRowsStore() {
  return useAtomValue(harnessRowsAtom)
}
