import type { PullRequestRow } from '@watchtower/shared/schemas/pull-requests'
import type { WorkspacePullRequestSummary } from '@watchtower/shared/schemas/workspace-pull-requests'

/** "Jul 10". Invalid or empty input shows an em dash. */
export function formatDayShort(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** Joined with a hyphen, never an en or em dash (repo copy rules). */
export function spanLabel(firstStarted: string, lastEnded: string): string {
  const start = formatDayShort(firstStarted)
  const end = formatDayShort(lastEnded)
  if (start === '—' && end === '—') return '—'
  return start === end ? start : `${start} - ${end}`
}

const STATE_LABELS = { open: 'Open', closed: 'Closed', merged: 'Merged' } as const

export function pullRequestStateLabel({ state, isDraft }: Pick<WorkspacePullRequestSummary, 'state' | 'isDraft'>) {
  return state === 'open' && isDraft ? 'Draft' : STATE_LABELS[state]
}

export function sessionWord(n: number): string {
  return n === 1 ? 'session' : 'sessions'
}

/** Sums the visible rows rounded the same way, so the total matches the cards. */
export function summarizePullRequests(rows: PullRequestRow[]): { attributedCost: number; count: number } {
  return {
    attributedCost: rows.reduce((sum, row) => sum + Number(row.cost.toFixed(2)), 0),
    count: rows.length,
  }
}

/** Ignores unparseable timestamps; with none valid it shows an em dash. */
export function payloadSpan(rows: PullRequestRow[]): string {
  const times = rows
    .flatMap(row => [Date.parse(row.firstStarted), Date.parse(row.lastEnded)])
    .filter(ms => !Number.isNaN(ms))
  if (times.length === 0) return '—'
  return spanLabel(new Date(Math.min(...times)).toISOString(), new Date(Math.max(...times)).toISOString())
}
