import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import * as Atom from 'effect/reactivity/Atom'
import { useCallback, useContext, useEffect } from 'react'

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
import { scanStateAtom } from '@/renderer/stores/atoms/scan'
import { pinWindowAtom, querySnapshot, useRemoteQuery } from '@/renderer/stores/hooks/use-remote-query'
import type { HarnessKind, HarnessSettingsPatch } from '@/shared/schemas/harness-settings.js'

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
  const update = useCallback((patch: HarnessSettingsPatch) => updateHarnessSettings(registry, patch), [registry])
  return {
    settings: useRemoteQuery(harnessSettingsQuery, HARNESS_SETTINGS_REQUEST, () => 'harness-settings'),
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
  const update = useCallback((request: { readonly kind: HarnessKind }) => updateHarness(registry, request), [registry])
  return {
    rows: useRemoteQuery(harnessMaintenanceQuery, HARNESS_MAINTENANCE_REQUEST, () => 'harness-maintenance'),
    /** `check({})` checks every detected Harness; `check({ kind })` one. Each call resolves with its own result. */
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

/** Models a Harness lists on its live connection, read from the same inspection the model picker uses. */
export function useHarnessDiscoveredModelsStore(kind: string): HarnessDiscoveredModels {
  const connections = useWorkspaceConnections().data?.items ?? null
  const connection = connections?.find(item => item.harnessKind === kind) ?? null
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
