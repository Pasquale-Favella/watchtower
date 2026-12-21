import type { HarnessMaintenanceRow } from '@watchtower/shared/schemas/harness-maintenance'
import type { HarnessKind } from '@watchtower/shared/schemas/harness-settings'

import { nameOf } from '@/renderer/features/updates/update-everything'

import { describeUpdateState, isUpdateInFlight } from './harness-updates'

export type HarnessUpdateNoticeTone = 'loading' | 'success' | 'warning' | 'error'

export interface HarnessUpdateNoticeView {
  /** Changes whenever the notice's content does, so the toast is raised again for a new result. */
  readonly key: string
  readonly tone: HarnessUpdateNoticeTone
  readonly title: string
  readonly description: string
  /** The Harness Settings > Providers opens on from the notice's Open Providers action. */
  readonly kind: HarnessKind
  readonly dismissible: boolean
  /** Dismiss keys recorded when the notice is seen; empty while an update is still running. */
  readonly dismissKeys: readonly string[]
  /** Success results leave on their own after this many milliseconds. */
  readonly dismissAfterMs: number | null
}

export interface HarnessUpdateNoticeOptions {
  /** Only results that finished at or after this time (ms since epoch) are shown: hides stale results. */
  readonly visibleAfter: number
  readonly dismissedKeys: ReadonlySet<string>
}

export const NOTICE_SUCCESS_VISIBLE_MS = 6000

type Names = Partial<Record<HarnessKind, string>>

const finishedMs = (row: HarnessMaintenanceRow): number => {
  const value = row.updateState?.finishedAt
  return value ? Date.parse(value) : Number.NaN
}

/** Instance rows carry their own display name; older rows fall back to the driver's name. */
const rowName = (row: HarnessMaintenanceRow, names: Names): string => row.displayName ?? nameOf(row.driver, names)

export function noticeDismissKey(row: HarnessMaintenanceRow): string {
  const state = row.updateState
  return `${state?.status}:${row.driver}:${state?.finishedAt ?? 'pending'}`
}

function plural(count: number, one: string, other: string): string {
  return `${count} ${count === 1 ? one : other}`
}

function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names.join('')
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`
}

function newestFirst(rows: readonly HarnessMaintenanceRow[]): HarnessMaintenanceRow[] {
  return rows.toSorted((left, right) => (finishedMs(right) || 0) - (finishedMs(left) || 0))
}

/**
 * The Harness update notice, raised as a toast: progress while a Harness update is queued or running, then the newest
 * result that finished since the app launched (or the last dismissal) and has not been dismissed.
 */
export function resolveHarnessUpdateNotice(
  rows: readonly HarnessMaintenanceRow[] | null,
  names: Names,
  options: HarnessUpdateNoticeOptions,
): HarnessUpdateNoticeView | null {
  if (rows === null) return null

  const active = rows.filter(row => isUpdateInFlight(row.updateState))
  const first = active[0]
  if (first) {
    const activeNames = active.map(row => rowName(row, names))
    const running = active.some(row => row.updateState?.status === 'running')
    return {
      key: `loading:${active
        .map(row => `${row.driver}:${row.updateState?.status}`)
        .toSorted()
        .join('|')}`,
      tone: 'loading',
      title:
        active.length === 1
          ? `${running ? 'Updating' : 'Waiting to update'} ${activeNames[0]}`
          : `Updating ${plural(active.length, 'harness', 'harnesses')}`,
      description:
        active.length === 1
          ? (describeUpdateState(first.updateState, activeNames[0] ?? first.driver) ?? '')
          : `${nameList(activeNames)} are updating.`,
      kind: first.driver,
      dismissible: false,
      dismissKeys: [],
      dismissAfterMs: null,
    }
  }

  const recent = rows.filter(row => {
    const state = row.updateState
    if (state?.status !== 'failed' && state?.status !== 'succeeded' && state?.status !== 'unchanged') return false
    const finished = finishedMs(row)
    return (
      !Number.isNaN(finished) && finished >= options.visibleAfter && !options.dismissedKeys.has(noticeDismissKey(row))
    )
  })

  const failed = newestFirst(recent.filter(row => row.updateState?.status === 'failed'))
  const stale = newestFirst(
    recent.filter(row => row.updateState?.status === 'unchanged' && row.advisory.status === 'behind_latest'),
  )
  const succeeded = newestFirst(recent.filter(row => row.updateState?.status === 'succeeded'))

  const candidates: { view: HarnessUpdateNoticeView; newest: number }[] = []
  const failedFirst = failed[0]
  if (failedFirst) {
    const failedNames = failed.map(row => rowName(row, names))
    candidates.push({
      newest: finishedMs(failedFirst),
      view: {
        key: `error:${failed.map(noticeDismissKey).toSorted().join('|')}`,
        tone: 'error',
        title:
          failed.length === 1
            ? `Could not update ${failedNames[0]}`
            : `${plural(failed.length, 'harness update', 'harness updates')} failed`,
        description:
          failed.length === 1
            ? (failedFirst.updateState?.message ?? `${failedNames[0]} could not be updated.`)
            : `${nameList(failedNames)} failed to update. Open Providers for details.`,
        kind: failedFirst.driver,
        dismissible: true,
        dismissKeys: failed.map(noticeDismissKey),
        dismissAfterMs: null,
      },
    })
  }

  const staleFirst = stale[0]
  if (staleFirst) {
    const staleNames = stale.map(row => rowName(row, names))
    candidates.push({
      newest: finishedMs(staleFirst),
      view: {
        key: `warning:${stale.map(noticeDismissKey).toSorted().join('|')}`,
        tone: 'warning',
        title:
          stale.length === 1
            ? `${staleNames[0]} still needs an update`
            : `${plural(stale.length, 'harness', 'harnesses')} still need updates`,
        description: `${nameList(staleNames)} still appears outdated. Open Providers for details.`,
        kind: staleFirst.driver,
        dismissible: true,
        dismissKeys: stale.map(noticeDismissKey),
        dismissAfterMs: null,
      },
    })
  }

  const succeededFirst = succeeded[0]
  if (succeededFirst) {
    const doneNames = succeeded.map(row => rowName(row, names))
    const version = succeededFirst.advisory.currentVersion ?? succeededFirst.advisory.latestVersion
    candidates.push({
      newest: finishedMs(succeededFirst),
      view: {
        key: `success:${succeeded.map(noticeDismissKey).toSorted().join('|')}`,
        tone: 'success',
        title:
          succeeded.length === 1
            ? `Updated ${doneNames[0]}${version ? ` to ${version}` : ''}`
            : `${plural(succeeded.length, 'harness', 'harnesses')} updated`,
        description:
          succeeded.length === 1
            ? (succeededFirst.updateState?.message ?? 'Update finished.')
            : `${nameList(doneNames)} are up to date.`,
        kind: succeededFirst.driver,
        dismissible: false,
        dismissKeys: succeeded.map(noticeDismissKey),
        dismissAfterMs: NOTICE_SUCCESS_VISIBLE_MS,
      },
    })
  }

  return candidates.toSorted((left, right) => right.newest - left.newest)[0]?.view ?? null
}
