import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import * as Atom from 'effect/reactivity/Atom'
import { useCallback, useContext, useEffect, useMemo } from 'react'

import {
  acpRegistrySearchKey,
  acpRegistrySearchQuery,
  prepareAcpAgent,
  uninstallAcpAgent,
} from '@/renderer/features/settings/acp-registry-atoms'
import {
  activeCurrencyAtom,
  cadenceAtom,
  currencyOptionsAtom,
  setCadenceAtom,
  setCurrencyAtom,
} from '@/renderer/features/settings/atoms'
import {
  clearDataAtom,
  getMcpConnectionAtom,
  MCP_STATUS_REQUEST,
  mcpStatusQuery,
  openSystemSettingsAtom,
  PROVIDERS_REQUEST,
  providersQuery,
  regenerateMcpTokenAtom,
  setMcpStartupModeAtom,
  SETTINGS_INFO_REQUEST,
  settingsInfoQuery,
} from '@/renderer/features/settings/capability-atoms'
import {
  exportMachineAtom,
  exportNowAtom,
  selectExportFormat,
  selectExportFormatAtom,
  selectExporting,
  selectExportMessage,
} from '@/renderer/features/settings/export-atoms'
import {
  cancelHarnessAuth,
  completeHarnessAuth,
  harnessAuthKey,
  harnessAuthStateQuery,
  logoutHarnessAuth,
  respondHarnessAuth,
  startHarnessAuth,
} from '@/renderer/features/settings/harness-auth-atoms'
import {
  cancelHarnessInstall,
  harnessInstallKey,
  harnessInstallStateQuery,
  removeHarnessInstall,
  startHarnessInstall,
} from '@/renderer/features/settings/harness-install-atoms'
import {
  createHarnessInstance,
  harnessInstanceIdsInUse,
  removeHarnessInstance,
  selectHarnessInstances,
  upsertHarnessInstance,
} from '@/renderer/features/settings/harness-instances-atoms'
import {
  checkHarnessVersions,
  HARNESS_MAINTENANCE_REQUEST,
  type HarnessMaintenanceCheckRequest,
  harnessMaintenanceQuery,
  updateHarness,
} from '@/renderer/features/settings/harness-maintenance-atoms'
import { harnessRowsAtom } from '@/renderer/features/settings/harness-rows-atoms'
import {
  HARNESS_SETTINGS_REQUEST,
  harnessSettingsQuery,
  refreshHarnessesAtom,
  updateHarnessSettings,
} from '@/renderer/features/settings/harness-settings-atoms'
import { preferencesAtom, setPreferencesAtom } from '@/renderer/features/settings/preferences-atoms'
import {
  canRequestUpdate,
  checkForUpdatesAtom,
  downloadUpdateAtom,
  installUpdateAtom,
  loadUpdateStatusAtom,
  selectUpdateActivity,
  selectUpdateCommandVisible,
  selectUpdateError,
  selectUpdateStatus,
  updatesMachineAtom,
} from '@/renderer/features/settings/updates-atoms'
import { useWorkspaceConnectionCatalog, useWorkspaceConnections } from '@/renderer/features/workspace/connection-hooks'
import { connectionForInstance } from '@/renderer/features/workspace/model-picker/connection-identity'
import { scanStateAtom } from '@/renderer/stores/atoms/scan'
import { pinWindowAtom, querySnapshot, useRemoteQuery } from '@/renderer/stores/hooks/use-remote-query'
import type {
  AcpRegistryPrepareInput,
  AcpRegistrySearchInput,
  AcpRegistryUninstallInput,
} from '@/shared/schemas/acp-registry.js'
import type {
  HarnessAuthCompleteInput,
  HarnessAuthRespondInput,
  HarnessAuthStartInput,
} from '@/shared/schemas/harness-auth.js'
import type { HarnessDriver, HarnessInstanceId } from '@/shared/schemas/harness-drivers.js'
import type { HarnessInstallCancelInput } from '@/shared/schemas/harness-install.js'
import type { HarnessInstanceConfig, HarnessSettingsMutation } from '@/shared/schemas/harness-settings.js'

const fdaNeededAtom = Atom.make(get => get(scanStateAtom).fdaNeeded)

export function useSettingsPreferencesStore() {
  return { preferences: useAtomValue(preferencesAtom), setPreferences: useAtomSet(setPreferencesAtom) }
}

export function useSettingsGeneralStore() {
  const cadenceChange = useAtomValue(setCadenceAtom)
  const currencyChange = useAtomValue(setCurrencyAtom)
  const cadenceError = querySnapshot(cadenceChange).error
  const currencyError = querySnapshot(currencyChange).error
  return {
    fdaNeeded: useAtomValue(fdaNeededAtom),
    preferences: useAtomValue(preferencesAtom),
    cadence: useAtomValue(cadenceAtom),
    currency: useAtomValue(activeCurrencyAtom),
    currencyOptions: useAtomValue(currencyOptionsAtom),
    setPreferences: useAtomSet(setPreferencesAtom),
    setCadence: useAtomSet(setCadenceAtom),
    setCurrency: useAtomSet(setCurrencyAtom),
    cadencePending: cadenceChange.waiting,
    currencyPending: currencyChange.waiting,
    cadenceError,
    currencyError,
    openSystemSettings: useAtomSet(openSystemSettingsAtom, { mode: 'promise' }),
    settingsInfo: useRemoteQuery(settingsInfoQuery, SETTINGS_INFO_REQUEST, () => 'settings-info'),
  }
}

export function useSettingsProvidersStore() {
  return useRemoteQuery(providersQuery, PROVIDERS_REQUEST, () => 'providers')
}

export function useSettingsPrivacyStore() {
  return {
    info: useRemoteQuery(settingsInfoQuery, SETTINGS_INFO_REQUEST, () => 'settings-info'),
    clearData: useAtomSet(clearDataAtom, { mode: 'promise' }),
  }
}

export function useSettingsSkillsStore() {
  const { skillsFrequency, skillsSpread } = useAtomValue(preferencesAtom)
  return {
    frequency: skillsFrequency,
    spread: skillsSpread,
    updatePreferences: useAtomSet(setPreferencesAtom),
  }
}

export function useSettingsExportStore() {
  const machine = useAtomValue(exportMachineAtom)
  return {
    format: selectExportFormat(machine),
    exporting: selectExporting(machine),
    result: selectExportMessage(machine),
    selectFormat: useAtomSet(selectExportFormatAtom),
    exportNow: useAtomSet(exportNowAtom),
  }
}

export function useSettingsUpdatesStore() {
  const machine = useAtomValue(updatesMachineAtom)
  return {
    status: selectUpdateStatus(machine),
    activity: selectUpdateActivity(machine),
    error: selectUpdateError(machine),
    loadFailed: machine.state === 'load-error',
    canCheck: canRequestUpdate(machine, 'check'),
    canDownload: canRequestUpdate(machine, 'download'),
    canInstall: canRequestUpdate(machine, 'install'),
    showDownload: selectUpdateCommandVisible(machine, 'download'),
    showInstall: selectUpdateCommandVisible(machine, 'install'),
    check: useAtomSet(checkForUpdatesAtom),
    download: useAtomSet(downloadUpdateAtom),
    install: useAtomSet(installUpdateAtom),
    load: useAtomSet(loadUpdateStatusAtom),
  }
}

export function useSettingsMcpStore() {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, setMcpStartupModeAtom)
    pinWindowAtom(registry, regenerateMcpTokenAtom)
  }, [registry])
  const resetConnection = useAtomSet(getMcpConnectionAtom)
  const clearConnection = useCallback(() => resetConnection(Atom.Reset), [resetConnection])
  return {
    status: useRemoteQuery(mcpStatusQuery, MCP_STATUS_REQUEST, () => 'mcp-status'),
    setStartupMode: useAtomSet(setMcpStartupModeAtom, { mode: 'promise' }),
    getConnection: useAtomSet(getMcpConnectionAtom, { mode: 'promise' }),
    clearConnection,
    regenerateToken: useAtomSet(regenerateMcpTokenAtom, { mode: 'promise' }),
  }
}

/** Settings > Providers: the renderer-safe Harness Settings view and its commands (ADR 0048). */
export function useHarnessSettingsStore() {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, refreshHarnessesAtom)
  }, [registry])
  const update = useCallback((patch: HarnessSettingsMutation) => updateHarnessSettings(registry, patch), [registry])
  const reload = useAtomSet(harnessSettingsQuery.refreshAtom)
  const reloadSettings = useCallback(() => reload(), [reload])
  return {
    settings: useRemoteQuery(harnessSettingsQuery, HARNESS_SETTINGS_REQUEST, () => 'harness-settings'),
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
    rows: useRemoteQuery(harnessMaintenanceQuery, HARNESS_MAINTENANCE_REQUEST, () => 'harness-maintenance'),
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

export interface HarnessDiscoveredModels {
  readonly state: 'loading' | 'listed' | 'session' | 'unavailable'
  readonly models: readonly { readonly id: string; readonly label: string; readonly description?: string | undefined }[]
  readonly retry: () => void
}

/** Models a Harness Instance lists on its live connection, read from the same inspection the model picker uses. The
 *  connection is the one that runs this instance (its own id, or the kind's default instance). */
export function useHarnessDiscoveredModelsStore(instanceId: string): HarnessDiscoveredModels {
  const connections = useWorkspaceConnections().data?.items ?? null
  const connection = connectionForInstance(connections, instanceId)
  const catalog = useWorkspaceConnectionCatalog(connection?.connectionId ?? '')
  const items = catalog.inspection?.capabilities.models
  const retry = catalog.retry
  if (connections !== null && connection === null) return { state: 'unavailable', models: [], retry }
  if (items === undefined) return { state: catalog.failed ? 'unavailable' : 'loading', models: [], retry }
  if (items.state === 'connection-scoped') return { state: 'listed', models: items.items, retry }
  return { state: 'session', models: items.items, retry }
}

/** Settings > About: the "Automatically check for updates" switch (ADR 0048); `enabled` is null until loaded. */
export function useAutomaticUpdateChecksStore() {
  const { settings, update } = useHarnessSettingsStore()
  const setEnabled = useCallback(
    (enabled: boolean) => update({ _tag: 'set-automatic-update-checks', enabled }),
    [update],
  )
  return { enabled: settings.data?.automaticUpdateChecks ?? null, loadError: settings.error, setEnabled }
}

/** Settings > Providers: every Harness Instance (stored plus synthesized defaults) and the instance commands
 *  (ADR 0049). Commands resolve `{ ok, settings }` or `{ ok: false, message }`; writes may overlap. */
export function useHarnessInstancesStore() {
  const registry = useContext(RegistryContext)
  const settings = useRemoteQuery(harnessSettingsQuery, HARNESS_SETTINGS_REQUEST, () => 'harness-settings')
  const create = useCallback(
    (instanceId: HarnessInstanceId, instance: HarnessInstanceConfig) =>
      createHarnessInstance(registry, instanceId, instance),
    [registry],
  )
  const upsert = useCallback(
    (instanceId: HarnessInstanceId, instance: HarnessInstanceConfig) =>
      upsertHarnessInstance(registry, instanceId, instance),
    [registry],
  )
  const remove = useCallback((instanceId: HarnessInstanceId) => removeHarnessInstance(registry, instanceId), [registry])
  return {
    settings,
    /** Null while loading. */
    instances: selectHarnessInstances(settings.data),
    /** Ids a new instance must not take (for `deriveAvailableInstanceId`). */
    idsInUse: harnessInstanceIdsInUse(settings.data),
    create,
    upsert,
    remove,
  }
}

/** Add provider's ACP Registry search for `request` (null selects nothing), plus prepare and uninstall. */
export function useAcpRegistryStore(request: AcpRegistrySearchInput | null) {
  const registry = useContext(RegistryContext)
  const prepare = useCallback((input: AcpRegistryPrepareInput) => prepareAcpAgent(registry, input), [registry])
  const uninstall = useCallback((input: AcpRegistryUninstallInput) => uninstallAcpAgent(registry, input), [registry])
  const reload = useAtomSet(acpRegistrySearchQuery.refreshAtom)
  const refresh = useCallback(() => reload(), [reload])
  return {
    search: useRemoteQuery(acpRegistrySearchQuery, request, acpRegistrySearchKey),
    /** Re-runs the current search, so a failed one can be retried. */
    refresh,
    prepare,
    uninstall,
  }
}

/** Removes a registry agent's managed files without selecting a search, so it can run beside the wizard's own. The
 *  backend refuses while an instance still uses the agent. */
export function useAcpRegistryUninstallStore() {
  const registry = useContext(RegistryContext)
  return useCallback((input: AcpRegistryUninstallInput) => uninstallAcpAgent(registry, input), [registry])
}

/** The Managed Runtime install of one driver (Antigravity today) and its commands. `refresh` re-runs the state
 *  query, so a failed load can be retried. */
export function useHarnessInstallStore(driver: HarnessDriver | null) {
  const registry = useContext(RegistryContext)
  const request = useMemo(() => (driver === null ? null : { driver }), [driver])
  const start = useCallback(
    (input: { readonly driver: HarnessDriver }) => startHarnessInstall(registry, input),
    [registry],
  )
  const cancel = useCallback((input: HarnessInstallCancelInput) => cancelHarnessInstall(registry, input), [registry])
  const remove = useCallback(
    (input: { readonly driver: HarnessDriver }) => removeHarnessInstall(registry, input),
    [registry],
  )
  const reload = useAtomSet(harnessInstallStateQuery.refreshAtom)
  const refresh = useCallback(() => reload(), [reload])
  return { state: useRemoteQuery(harnessInstallStateQuery, request, harnessInstallKey), refresh, start, cancel, remove }
}

/** Sign-in of one Harness Instance and its commands. The renderer never receives a secret back. */
export function useHarnessAuthStore(instanceId: HarnessInstanceId | null) {
  const registry = useContext(RegistryContext)
  const request = useMemo(() => (instanceId === null ? null : { instanceId }), [instanceId])
  const start = useCallback((input: HarnessAuthStartInput) => startHarnessAuth(registry, input), [registry])
  const respond = useCallback((input: HarnessAuthRespondInput) => respondHarnessAuth(registry, input), [registry])
  const complete = useCallback((input: HarnessAuthCompleteInput) => completeHarnessAuth(registry, input), [registry])
  const cancel = useCallback(
    (input: { readonly instanceId: HarnessInstanceId; readonly flowId: string }) => cancelHarnessAuth(registry, input),
    [registry],
  )
  const logout = useCallback(
    (input: { readonly instanceId: HarnessInstanceId }) => logoutHarnessAuth(registry, input),
    [registry],
  )
  const reload = useAtomSet(harnessAuthStateQuery.refreshAtom)
  const refresh = useCallback(() => reload(), [reload])
  return {
    state: useRemoteQuery(harnessAuthStateQuery, request, harnessAuthKey),
    /** Re-runs the state query, so a failed load can be retried. */
    refresh,
    start,
    respond,
    complete,
    cancel,
    logout,
  }
}
