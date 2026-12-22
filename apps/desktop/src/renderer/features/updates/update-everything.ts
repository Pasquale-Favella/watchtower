import type { HarnessKind } from '@watchtower/shared/schemas/harness-settings'
import type { UpdateStatus } from '@watchtower/shared/schemas/updates'

import type { HarnessMaintenanceUpdateResult } from '@/renderer/features/harnesses/public'
import { HARNESS_DEFAULT_NAMES, type HarnessEntry } from '@/renderer/features/harnesses/public'

import { isUpdateInFlight } from './harness-updates'

/** One Harness row in the "Update everything" confirmation. */
export interface HarnessUpdateItem {
  readonly kind: HarnessKind
  readonly name: string
  readonly currentVersion: string | null
  readonly latestVersion: string | null
  /** Display-only command; run by Watchtower for one-click rows, copied by the user for manual rows. */
  readonly command: string | null
  /** Why no one-click update exists (manual rows only). */
  readonly manualReason: string | null
}

export interface UpdateEverythingPlan {
  /** The app update the run would download and install; null when the app has nothing to update. */
  readonly app: { readonly version: string | null; readonly phase: 'available' | 'downloading' | 'ready' } | null
  readonly harnesses: readonly HarnessUpdateItem[]
  /** Behind-latest Harnesses Watchtower cannot update itself. */
  readonly manual: readonly HarnessUpdateItem[]
}

const MANUAL_FALLBACK_REASON = 'Watchtower cannot update this installation. Run the command yourself.'

function toItem(entry: HarnessEntry): HarnessUpdateItem {
  const advisory = entry.advisory
  return {
    kind: entry.kind,
    name: entry.displayName,
    currentVersion: advisory?.currentVersion ?? entry.version,
    latestVersion: advisory?.latestVersion ?? null,
    command: advisory?.updateCommand ?? null,
    manualReason: entry.canUpdate ? null : (advisory?.manualReason ?? MANUAL_FALLBACK_REASON),
  }
}

/** The app update is part of a run until it installs: a download already running is waited for. */
export function appUpdateStep(status: UpdateStatus | null): UpdateEverythingPlan['app'] {
  if (status === null || !status.installSupported || !status.updateAvailable) return null
  if (status.phase === 'available' || status.phase === 'downloading' || status.phase === 'ready') {
    return { version: status.latestVersion, phase: status.phase }
  }
  return null
}

export function buildUpdatePlan(status: UpdateStatus | null, entries: readonly HarnessEntry[]): UpdateEverythingPlan {
  const harnesses: HarnessUpdateItem[] = []
  const manual: HarnessUpdateItem[] = []
  for (const entry of entries) {
    if (!entry.updateAvailable || !entry.enabled) continue
    if (entry.tone === 'not-installed' || entry.tone === 'pending' || entry.tone === 'disabled') continue
    if (entry.canUpdate) {
      if (!isUpdateInFlight(entry.updateState)) harnesses.push(toItem(entry))
    } else {
      manual.push(toItem(entry))
    }
  }
  return { app: appUpdateStep(status), harnesses, manual }
}

export function versionArrow(item: Pick<HarnessUpdateItem, 'currentVersion' | 'latestVersion'>): string | null {
  if (item.currentVersion && item.latestVersion) return `${item.currentVersion} → ${item.latestVersion}`
  if (item.latestVersion) return `Latest ${item.latestVersion}`
  return null
}

function plural(count: number, one: string, other: string): string {
  return `${count} ${count === 1 ? one : other}`
}

/** Tooltip headline for the combined state, e.g. "Update Watchtower 0.3.0 and 2 harnesses". */
export function everythingSummary(plan: UpdateEverythingPlan): string {
  const parts: string[] = []
  if (plan.app) parts.push(plan.app.version ? `Watchtower ${plan.app.version}` : 'Watchtower')
  if (plan.harnesses.length === 1 && plan.harnesses[0]) parts.push(plan.harnesses[0].name)
  else if (plan.harnesses.length > 1) parts.push(plural(plan.harnesses.length, 'harness', 'harnesses'))
  return `Update ${parts.join(' and ')}`
}

// ── Selection ────────────────────────────────────────────────────────────────

export interface UpdateSelection {
  readonly app: boolean
  readonly kinds: readonly HarnessKind[]
}

export function defaultSelection(plan: UpdateEverythingPlan): UpdateSelection {
  return { app: plan.app !== null, kinds: plan.harnesses.map(item => item.kind) }
}

export function toggleKind(selection: UpdateSelection, kind: HarnessKind): UpdateSelection {
  return selection.kinds.includes(kind)
    ? { ...selection, kinds: selection.kinds.filter(candidate => candidate !== kind) }
    : { ...selection, kinds: [...selection.kinds, kind] }
}

/** Drops anything the plan no longer offers (an update finished while the dialog was open). */
export function reconcileSelection(selection: UpdateSelection, plan: UpdateEverythingPlan): UpdateSelection {
  const offered = new Set(plan.harnesses.map(item => item.kind))
  return { app: selection.app && plan.app !== null, kinds: selection.kinds.filter(kind => offered.has(kind)) }
}

export function selectionCount(selection: UpdateSelection): number {
  return selection.kinds.length + (selection.app ? 1 : 0)
}

export function confirmLabel(selection: UpdateSelection): string {
  const count = selectionCount(selection)
  return count === 0 ? 'Update' : `Update ${count}`
}

// ── Run ──────────────────────────────────────────────────────────────────────

/** How long the "restarting" countdown runs before the downloaded update installs. */
export const RESTART_DELAY_MS = 5000

export type EverythingPhase = 'harnesses' | 'downloading' | 'countdown' | 'postponed' | 'installing' | 'done'

export interface UpdateEverythingRun {
  readonly phase: EverythingPhase
  readonly kinds: readonly HarnessKind[]
  readonly includeApp: boolean
  readonly appVersion: string | null
  readonly restartAt: number | null
  /** One line per Harness update that failed or an app step that did not finish. */
  readonly failures: readonly string[]
  readonly updated: readonly HarnessKind[]
}

export function startRun(selection: UpdateSelection, plan: UpdateEverythingPlan): UpdateEverythingRun {
  return {
    phase: selection.kinds.length > 0 ? 'harnesses' : 'downloading',
    kinds: selection.kinds,
    includeApp: selection.app && plan.app !== null,
    appVersion: plan.app?.version ?? null,
    restartAt: null,
    failures: [],
    updated: [],
  }
}

export function isRunActive(run: UpdateEverythingRun | null): boolean {
  return run !== null && (run.phase === 'harnesses' || run.phase === 'downloading' || run.phase === 'installing')
}

/** A run that is waiting on the user (countdown, postponed) still owns the Update button's restart state. */
export function isRunPendingRestart(run: UpdateEverythingRun | null): boolean {
  return run !== null && (run.phase === 'countdown' || run.phase === 'postponed')
}

export function nameOf(kind: HarnessKind, names: Partial<Record<HarnessKind, string>>): string {
  return names[kind] ?? HARNESS_DEFAULT_NAMES[kind]
}

export interface HarnessUpdateOutcome {
  readonly kind: HarnessKind
  readonly result: HarnessMaintenanceUpdateResult
}

/**
 * Splits finished Harness updates into the kinds that were updated and one failure line per kind that was not: a
 * rejected command and a row that reports `failed` both count. Shared by "Update everything" and Settings > Providers.
 */
export function summarizeHarnessUpdates(
  outcomes: readonly HarnessUpdateOutcome[],
  names: Partial<Record<HarnessKind, string>>,
): { readonly failures: string[]; readonly updated: HarnessKind[] } {
  const failures: string[] = []
  const updated: HarnessKind[] = []
  for (const { kind, result } of outcomes) {
    if (!result.ok) failures.push(`${nameOf(kind, names)}: ${result.message}`)
    else if (result.row.updateState?.status === 'failed') {
      failures.push(`${nameOf(kind, names)}: ${result.row.updateState.message ?? 'Update failed.'}`)
    } else updated.push(kind)
  }
  return { failures, updated }
}

export function countdownSeconds(restartAt: number | null, now: number): number {
  if (restartAt === null) return 0
  return Math.max(0, Math.ceil((restartAt - now) / 1000))
}

export function restartNoticeText(run: UpdateEverythingRun, now: number): string {
  if (run.phase === 'postponed') return 'Update downloaded. Restart when you are ready.'
  const seconds = countdownSeconds(run.restartAt, now)
  return `Restarting Watchtower to finish updating in ${seconds}s`
}
