import { isHarnessKind } from '@watchtower/shared/schemas/harness-drivers'
import type { HarnessMaintenanceRow, HarnessUpdateState } from '@watchtower/shared/schemas/harness-maintenance'

import type { HarnessInstanceItem } from '@/renderer/features/harnesses/public'

// Update-related views of a Harness Instance: what the Harness update toast, "Update all" and the Providers page say about a
// version check or an update in flight.

/** Only default instances of command-line drivers have version rows today (other ids answer "not detected"). */
export function supportsMaintenance(item: Pick<HarnessInstanceItem, 'isDefault' | 'driver'>): boolean {
  return item.isDefault && isHarnessKind(item.driver)
}

export interface AdvisoryPresentation {
  readonly title: string
  readonly detail: string
  readonly updateCommand: string | null
  readonly canUpdate: boolean
}

/** What the update-available popover says, or null when the instance is not behind its latest version. */
export function advisoryPresentation(
  item: Pick<HarnessInstanceItem, 'advisory' | 'updateAvailable' | 'enabled' | 'displayName'>,
): AdvisoryPresentation | null {
  const advisory = item.advisory
  if (!item.updateAvailable || advisory === null) return null
  const versions =
    advisory.currentVersion && advisory.latestVersion
      ? `${item.displayName} ${advisory.currentVersion} can be updated to ${advisory.latestVersion}.`
      : advisory.latestVersion
        ? `${item.displayName} ${advisory.latestVersion} is available.`
        : `A newer version of ${item.displayName} is available.`
  return {
    title: 'Update available',
    detail: advisory.canUpdate
      ? versions
      : `${versions} ${advisory.manualReason ?? 'This installation has to be updated manually.'}`,
    updateCommand: advisory.updateCommand,
    canUpdate: advisory.canUpdate && item.enabled,
  }
}

export function isUpdateInFlight(state: HarnessUpdateState | null): boolean {
  return state?.status === 'queued' || state?.status === 'running'
}

/** Harnesses "Update all" would update: one-click candidates that are not already updating. */
export function updateCandidates<T extends Pick<HarnessInstanceItem, 'canUpdate' | 'updateState'>>(
  entries: readonly T[],
): T[] {
  return entries.filter(entry => entry.canUpdate && !isUpdateInFlight(entry.updateState))
}

export function updateAllTooltip(candidates: readonly Pick<HarnessInstanceItem, 'displayName' | 'advisory'>[]): string {
  if (candidates.length === 0) return 'Every Harness Watchtower can update is already up to date.'
  const lines = candidates.map(entry => {
    const advisory = entry.advisory
    const versions =
      advisory?.currentVersion && advisory.latestVersion
        ? ` (${advisory.currentVersion} to ${advisory.latestVersion})`
        : ''
    return `${entry.displayName}${versions}`
  })
  return `Updates ${candidates.length === 1 ? '1 Harness' : `${candidates.length} Harnesses`}:\n${lines.join('\n')}`
}

export function describeUpdateState(state: HarnessUpdateState | null, name: string): string | null {
  if (!state) return null
  switch (state.status) {
    case 'queued':
      return `Waiting to update ${name}…`
    case 'running':
      return `Updating ${name}…`
    case 'succeeded':
      return state.message ?? `${name} was updated.`
    case 'unchanged':
      return state.message ?? `${name} is already up to date.`
    case 'failed':
      return state.message ?? `${name} could not be updated.`
  }
}

/** The newest version-check time across the rows, or null when nothing was checked yet. */
export function latestCheckedAt(rows: readonly HarnessMaintenanceRow[] | null): string | null {
  let newest: string | null = null
  for (const row of rows ?? []) {
    if (row.checkedAt !== null && (newest === null || Date.parse(row.checkedAt) > Date.parse(newest))) {
      newest = row.checkedAt
    }
  }
  return newest
}

export function formatLastChecked(checkedAt: string | null, now: number): string {
  if (checkedAt === null) return 'Never checked'
  const time = Date.parse(checkedAt)
  if (Number.isNaN(time)) return 'Never checked'
  const minutes = Math.floor(Math.max(0, now - time) / 60_000)
  if (minutes < 1) return 'Checked just now'
  if (minutes < 60) return `Checked ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `Checked ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  const days = Math.floor(hours / 24)
  return `Checked ${days} ${days === 1 ? 'day' : 'days'} ago`
}
