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

/** Settings > Providers: the renderer-safe Harness Settings view and its commands (ADR 0048). */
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
    /** Re-reads the settings view, so a failed load can be retried. */
    reload: reloadSettings,
    /** Resolves `{ ok, settings }` or `{ ok: false, message }`; never rejects on RPC failure. Writes may overlap. */
    update,
    /** Re-detects and re-probes every Harness. */
    refresh: useAtomSet(refreshHarnessesAtom, { mode: 'promise' }),
  }
}

/** Harness Maintenance rows (version advisory, update state) and the explicit check/update commands. */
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
    /** `check({})` checks every detected Harness; `check({ instanceId })` one. Each call resolves with its own result. */
    check,
    /** Each call resolves with its own result, so several Harnesses can update at once. */
    update,
  }
}

/** Lifecycle Harness rows (status, auth, version, binary path in use); null until the first snapshot. */
export function useHarnessRowsStore() {
  return useAtomValue(harnessRowsAtom)
}
