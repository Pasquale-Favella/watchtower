import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import type { HarnessKind } from '@watchtower/shared/schemas/harness-settings'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { mergeHarnessEntries } from '@/renderer/features/harnesses/public'
import {
  useHarnessMaintenanceStore,
  useHarnessRowsStore,
  useHarnessSettingsStore,
} from '@/renderer/features/harnesses/public'
import { dismissHarnessPillAtom, harnessPillStateAtom } from '@/renderer/features/updates/harness-pill-atoms'
import { resolveHarnessPill } from '@/renderer/features/updates/harness-update-pill'
import { releaseNotesView } from '@/renderer/features/updates/release-notes'
import { resolveUpdateButton } from '@/renderer/features/updates/update-button'
import {
  buildUpdatePlan,
  isRunActive,
  nameOf,
  type UpdateSelection,
} from '@/renderer/features/updates/update-everything'
import {
  clearUpdateRunAtom,
  postponeRestartAtom,
  restartNowAtom,
  startUpdateEverythingAtom,
  updateEverythingRunAtom,
} from '@/renderer/features/updates/update-everything-atoms'
import { releasePageUrl, REPO_URL } from '@/renderer/features/updates/updates'
import { useOpenProvidersSettings } from '@/renderer/features/updates/use-providers-navigation'
import { useSettingsUpdatesStore } from '@/renderer/features/updates/use-update-status-store'
import { pinWindowAtom } from '@/renderer/platform/hooks/use-remote-query'
import { showErrorToast } from '@/renderer/platform/lib/error-toast'
import { remoteData } from '@/renderer/platform/lib/remote'

/** Keeps a manual check's spinner visible long enough to notice when the check itself returns instantly. */
const MIN_CHECK_SPIN_MS = 700

/** Everything the sidebar Update button needs: the resolved view, the plan and the commands behind each action. */
export function useSidebarUpdatesStore() {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, startUpdateEverythingAtom)
    pinWindowAtom(registry, restartNowAtom)
  }, [registry])

  const updates = useSettingsUpdatesStore()
  const maintenance = useHarnessMaintenanceStore()
  const harnessSettings = useHarnessSettingsStore()
  const harnessRows = useHarnessRowsStore()
  const run = useAtomValue(updateEverythingRunAtom)
  const startEverything = useAtomSet(startUpdateEverythingAtom, { mode: 'promise' })
  const restartNow = useAtomSet(restartNowAtom, { mode: 'promise' })
  const postpone = useAtomSet(postponeRestartAtom)
  const clearRun = useAtomSet(clearUpdateRunAtom)
  const [harnessChecking, setHarnessChecking] = useState(false)

  const settingsView = remoteData(harnessSettings.settings)
  const maintenanceRows = remoteData(maintenance.rows)
  const entries = useMemo(
    () => mergeHarnessEntries({ settings: settingsView, rows: harnessRows, maintenance: maintenanceRows }),
    [settingsView, harnessRows, maintenanceRows],
  )
  const names = useMemo(
    () =>
      Object.fromEntries(entries.map(entry => [entry.kind, entry.displayName])) as Partial<Record<HarnessKind, string>>,
    [entries],
  )
  const plan = useMemo(() => buildUpdatePlan(updates.status, entries), [updates.status, entries])
  const notes = useMemo(() => releaseNotesView(updates.status), [updates.status])
  const view = resolveUpdateButton({
    status: updates.status,
    activity: updates.activity,
    requestError: updates.error,
    loadFailed: updates.loadFailed,
    harnessChecking,
    plan,
    run,
  })

  const { check: checkApp, download, install } = updates
  const checkHarnesses = maintenance.check
  /** A manual check covers the app and every detected Harness, like the Settings buttons do separately. */
  const checkAll = useCallback(async () => {
    setHarnessChecking(true)
    try {
      checkApp(undefined)
      const [result] = await Promise.all([
        checkHarnesses({}),
        new Promise<void>(resolve => window.setTimeout(resolve, MIN_CHECK_SPIN_MS)),
      ])
      if (!result.ok) showErrorToast('harness-version-check', 'Could not check coding agent versions', result.message)
    } finally {
      setHarnessChecking(false)
    }
  }, [checkApp, checkHarnesses])

  // Surface what "Update everything" could not do. The run keeps its failures; each one is reported once.
  const reportedFailures = useRef(0)
  useEffect(() => {
    if (run === null || (run.phase === 'harnesses' && run.failures.length === 0)) {
      reportedFailures.current = 0
      return
    }
    if (run.phase === 'harnesses') return
    const fresh = run.failures.slice(reportedFailures.current)
    if (fresh.length === 0) return
    reportedFailures.current = run.failures.length
    showErrorToast('update-everything-failures', 'Some updates did not finish', fresh.join(' '))
  }, [run])

  const downloadApp = useCallback(() => download(undefined), [download])
  const installApp = useCallback(() => {
    if (run !== null) void restartNow(undefined)
    else install(undefined)
  }, [install, restartNow, run])

  const runEverything = useCallback(
    async (selection: UpdateSelection) => {
      const result = await startEverything({ selection, plan, names })
      if (!result.ok) showErrorToast('update-everything', 'Could not update everything', result.message)
    },
    [names, plan, startEverything],
  )

  return {
    view,
    plan,
    notes,
    releaseUrl: updates.status?.tag ? releasePageUrl(updates.status.tag) : `${REPO_URL}/releases/latest`,
    names,
    status: updates.status,
    run,
    running: isRunActive(run),
    checkAll,
    downloadApp,
    installApp,
    runEverything,
    postponeRestart: useCallback(() => postpone(undefined), [postpone]),
    dismissRunNotice: useCallback(() => clearRun(undefined), [clearRun]),
  }
}

/** The countdown notice after "Update everything": restart now, postpone or dismiss. */
export function useUpdateRestartStore() {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, restartNowAtom)
  }, [registry])
  const run = useAtomValue(updateEverythingRunAtom)
  const restartNow = useAtomSet(restartNowAtom, { mode: 'promise' })
  const postpone = useAtomSet(postponeRestartAtom)
  const clearRun = useAtomSet(clearUpdateRunAtom)
  return {
    run,
    restartNow: useCallback(() => void restartNow(undefined), [restartNow]),
    postponeRestart: useCallback(() => postpone(undefined), [postpone]),
    dismissRunNotice: useCallback(() => clearRun(undefined), [clearRun]),
  }
}

/** The transient Harness update pill: its resolved view plus dismiss and open-Providers commands. */
export function useHarnessUpdatePillStore() {
  const maintenance = useHarnessMaintenanceStore()
  const harnessSettings = useHarnessSettingsStore()
  const state = useAtomValue(harnessPillStateAtom)
  const dismiss = useAtomSet(dismissHarnessPillAtom)
  const openProviders = useOpenProvidersSettings()
  const rows = remoteData(maintenance.rows)
  const settingsView = remoteData(harnessSettings.settings)
  const names = useMemo(() => {
    const entries: [HarnessKind, string][] = []
    for (const [kind, settings] of Object.entries(settingsView?.instances ?? {})) {
      if (settings?.displayName) entries.push([kind as HarnessKind, settings.displayName])
    }
    return Object.fromEntries(entries) as Partial<Record<HarnessKind, string>>
  }, [settingsView])
  const view = useMemo(
    () => resolveHarnessPill(rows, names, { visibleAfter: state.visibleAfter, dismissedKeys: state.dismissedKeys }),
    [rows, names, state],
  )
  return { view, dismiss, openProviders, nameOf: (kind: HarnessKind) => nameOf(kind, names) }
}
