import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import type {
  AcpRegistryPrepareInput,
  AcpRegistrySearchInput,
  AcpRegistryUninstallInput,
} from '@watchtower/shared/schemas/acp-registry'
import type {
  HarnessAuthCompleteInput,
  HarnessAuthRespondInput,
  HarnessAuthStartInput,
} from '@watchtower/shared/schemas/harness-auth'
import type { HarnessDriver, HarnessInstanceId } from '@watchtower/shared/schemas/harness-drivers'
import type { HarnessInstallCancelInput } from '@watchtower/shared/schemas/harness-install'
import type { HarnessInstanceConfig } from '@watchtower/shared/schemas/harness-settings'
import type * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { useCallback, useContext, useEffect, useMemo } from 'react'
import { toast } from 'sonner'

import { HARNESS_SETTINGS_REQUEST, harnessSettingsSlot } from '@/renderer/features/harnesses/public'
import { useHarnessSettingsStore } from '@/renderer/features/harnesses/public'
import {
  acpRegistrySearchKey,
  acpRegistrySearchSlot,
  prepareAcpAgent,
  uninstallAcpAgent,
} from '@/renderer/features/settings/acp-registry-atoms'
import {
  clearDataAtom,
  getMcpConnectionAtom,
  MCP_STATUS_REQUEST,
  mcpStatusSlot,
  openSystemSettingsAtom,
  PROVIDERS_REQUEST,
  providersSlot,
  regenerateMcpTokenAtom,
  setMcpStartupModeAtom,
  SETTINGS_INFO_REQUEST,
  settingsInfoSlot,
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
  harnessAuthStateSlot,
  logoutHarnessAuth,
  respondHarnessAuth,
  startHarnessAuth,
} from '@/renderer/features/settings/harness-auth-atoms'
import {
  cancelHarnessInstall,
  harnessInstallKey,
  harnessInstallStateSlot,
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
import { useWorkspaceConnectionCatalog, useWorkspaceConnections } from '@/renderer/features/workspace/public'
import { connectionForInstance } from '@/renderer/features/workspace/public'
import { preferencesAtom, setPreferencesAtom } from '@/renderer/platform/atoms/preferences-atoms'
import { scanStateAtom } from '@/renderer/platform/atoms/scan-atoms'
import {
  activeCurrencyAtom,
  cadenceAtom,
  currencyOptionsAtom,
  setCadenceAtom,
  setCurrencyAtom,
} from '@/renderer/platform/atoms/settings-atoms'
import { pinWindowAtom, resultErrorMessage, useRemote } from '@/renderer/platform/hooks/use-remote-query'
import { dismissErrorToast, showErrorToast } from '@/renderer/platform/lib/error-toast'
import { remoteData, remoteErrorMessage, remoteNonNull } from '@/renderer/platform/lib/remote'

const fdaNeededAtom = Atom.make(get => get(scanStateAtom).fdaNeeded)

export function useSettingsPreferencesStore() {
  return { preferences: useAtomValue(preferencesAtom), setPreferences: useAtomSet(setPreferencesAtom) }
}

/**
 * A settings write whose failure is reported once, when it finishes: the stored result keeps the message, but a pane
 * that mounts over it later must not raise it again. A write superseded by a newer one leaves no failure and says
 * nothing; a new attempt closes the previous failure.
 */
function useReportedWrite<Value>(
  run: (value: Value) => Promise<unknown>,
  registry: AtomRegistry.AtomRegistry,
  resultAtom: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>,
  toastId: string,
  title: string,
): (value: Value) => void {
  return useCallback(
    (value: Value) => {
      dismissErrorToast(toastId)
      void run(value).catch(() => {
        const message = resultErrorMessage(registry.get(resultAtom))
        if (message !== null) showErrorToast(toastId, title, message)
      })
    },
    [run, registry, resultAtom, toastId, title],
  )
}

const CADENCE_TOAST_ID = 'settings:cadence'
const CURRENCY_TOAST_ID = 'settings:currency'

export function useSettingsGeneralStore() {
  const registry = useContext(RegistryContext)
  const cadenceChange = useAtomValue(setCadenceAtom)
  const currencyChange = useAtomValue(setCurrencyAtom)
  const runCadence = useAtomSet(setCadenceAtom, { mode: 'promise' })
  const runCurrency = useAtomSet(setCurrencyAtom, { mode: 'promise' })
  const setCadence = useReportedWrite(
    runCadence,
    registry,
    setCadenceAtom,
    CADENCE_TOAST_ID,
    "Couldn't change the scan cadence",
  )
  const setCurrency = useReportedWrite(
    runCurrency,
    registry,
    setCurrencyAtom,
    CURRENCY_TOAST_ID,
    "Couldn't change the display currency",
  )
  return {
    fdaNeeded: useAtomValue(fdaNeededAtom),
    preferences: useAtomValue(preferencesAtom),
    cadence: useAtomValue(cadenceAtom),
    currency: useAtomValue(activeCurrencyAtom),
    currencyOptions: useAtomValue(currencyOptionsAtom),
    setPreferences: useAtomSet(setPreferencesAtom),
    setCadence,
    setCurrency,
    cadencePending: cadenceChange.waiting,
    currencyPending: currencyChange.waiting,
    openSystemSettings: useAtomSet(openSystemSettingsAtom, { mode: 'promise' }),
    settingsInfo: useRemote(settingsInfoSlot, SETTINGS_INFO_REQUEST),
  }
}

export function useSettingsProvidersStore() {
  return remoteNonNull(useRemote(providersSlot, PROVIDERS_REQUEST))
}

export function useSettingsPrivacyStore() {
  return {
    info: useRemote(settingsInfoSlot, SETTINGS_INFO_REQUEST),
    clearData: useAtomSet(clearDataAtom, { mode: 'promise' }),
    clearing: useAtomValue(clearDataAtom).waiting,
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

const EXPORT_TOAST_ID = 'settings:export'

export function useSettingsExportStore() {
  const registry = useContext(RegistryContext)
  const machine = useAtomValue(exportMachineAtom)
  const runExport = useAtomSet(exportNowAtom, { mode: 'promise' })
  /** Runs the export, then raises its result (the file it wrote, or why it failed) as a toast. */
  const exportNow = useCallback(async () => {
    await runExport(undefined)
    const result = selectExportMessage(registry.get(exportMachineAtom))
    if (result === null) return
    if (result.ok) toast.success('Export finished', { id: EXPORT_TOAST_ID, description: result.text })
    else showErrorToast(EXPORT_TOAST_ID, "Couldn't export", result.text)
  }, [registry, runExport])
  return {
    format: selectExportFormat(machine),
    exporting: selectExporting(machine),
    selectFormat: useAtomSet(selectExportFormatAtom),
    exportNow,
  }
}

export function useSettingsMcpStore() {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, setMcpStartupModeAtom)
    pinWindowAtom(registry, regenerateMcpTokenAtom)
  }, [registry])
  const startupChange = useAtomValue(setMcpStartupModeAtom)
  const connectionRead = useAtomValue(getMcpConnectionAtom)
  const tokenChange = useAtomValue(regenerateMcpTokenAtom)
  const resetConnection = useAtomSet(getMcpConnectionAtom)
  const clearConnection = useCallback(() => resetConnection(Atom.Reset), [resetConnection])
  return {
    status: useRemote(mcpStatusSlot, MCP_STATUS_REQUEST, undefined, () => 'mcp-status'),
    setStartupMode: useAtomSet(setMcpStartupModeAtom, { mode: 'promise' }),
    getConnection: useAtomSet(getMcpConnectionAtom, { mode: 'promise' }),
    clearConnection,
    regenerateToken: useAtomSet(regenerateMcpTokenAtom, { mode: 'promise' }),
    busy: startupChange.waiting || connectionRead.waiting || tokenChange.waiting,
  }
}

export interface HarnessDiscoveredModels {
  readonly state: 'loading' | 'listed' | 'session' | 'unavailable'
  readonly models: readonly { readonly id: string; readonly label: string; readonly description?: string | undefined }[]
  readonly retry: () => void
}

/** Models a Harness Instance lists on its live connection, read from the same inspection the model picker uses. The
 *  connection is the one that runs this instance (its own id, or the kind's default instance). */
export function useHarnessDiscoveredModelsStore(instanceId: string): HarnessDiscoveredModels {
  const connections = remoteData(useWorkspaceConnections())?.items ?? null
  const connection = connectionForInstance(connections, instanceId)
  const catalog = useWorkspaceConnectionCatalog(connection?.connectionId ?? '')
  const items = remoteData(catalog.inspection)?.capabilities.models
  const retry = catalog.retry
  if (connections !== null && connection === null) return { state: 'unavailable', models: [], retry }
  if (items === undefined)
    return { state: catalog.inspection._tag === 'Failed' ? 'unavailable' : 'loading', models: [], retry }
  if (items.state === 'connection-scoped') return { state: 'listed', models: items.items, retry }
  return { state: 'session', models: items.items, retry }
}

/** Settings > About: the "Automatically check for and download updates" switch (ADR 0061); `enabled` is null until loaded. */
export function useAutomaticUpdateChecksStore() {
  const { settings, update } = useHarnessSettingsStore()
  const setEnabled = useCallback(
    (enabled: boolean) => update({ _tag: 'set-automatic-update-checks', enabled }),
    [update],
  )
  return {
    enabled: remoteData(settings)?.automaticUpdateChecks ?? null,
    loadError: remoteErrorMessage(settings),
    setEnabled,
  }
}

/** Settings > Providers: every Harness Instance (stored plus synthesized defaults) and the instance commands
 *  (ADR 0049). Commands resolve `{ ok, settings }` or `{ ok: false, message }`; writes may overlap. */
export function useHarnessInstancesStore() {
  const registry = useContext(RegistryContext)
  const settings = useRemote(harnessSettingsSlot, HARNESS_SETTINGS_REQUEST)
  const view = remoteData(settings)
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
    instances: selectHarnessInstances(view),
    /** Ids a new instance must not take (for `deriveAvailableInstanceId`). */
    idsInUse: harnessInstanceIdsInUse(view),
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
  const reload = useAtomSet(acpRegistrySearchSlot.refreshAtom)
  const refresh = useCallback(() => reload(), [reload])
  return {
    search: useRemote(acpRegistrySearchSlot, request, undefined, acpRegistrySearchKey),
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
  const reload = useAtomSet(harnessInstallStateSlot.refreshAtom)
  const refresh = useCallback(() => reload(), [reload])
  return {
    state: useRemote(harnessInstallStateSlot, request, undefined, harnessInstallKey),
    refresh,
    start,
    cancel,
    remove,
  }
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
  const reload = useAtomSet(harnessAuthStateSlot.refreshAtom)
  const refresh = useCallback(() => reload(), [reload])
  return {
    state: useRemote(harnessAuthStateSlot, request, undefined, harnessAuthKey),
    /** Re-runs the state query, so a failed load can be retried. */
    refresh,
    start,
    respond,
    complete,
    cancel,
    logout,
  }
}
