import {
  buildPrAttribution as buildPrAttributionFromSummaries,
  type PrAttribution,
  type PrRow,
  type PrTotals,
} from '@watchtower/core/analytics/attribution/pr-attribution'
import type { ProjectSummary, SessionSummary } from '@watchtower/core/domain/observations/types'
import {
  aggregateSessionRows,
  inferProvider,
  type SessionRow,
  sessionRowFromSummary,
} from '@watchtower/core/domain/sessions/session-row'

import { type AppPaths, overrideFor } from '../config/environment.js'
import { captureModelPricingCatalogue, getShortModelName } from '../pricing/models.js'

export { inferProvider, sessionRowFromSummary }
export type { SessionRow }

export function aggregateSessions(projects: ProjectSummary[]): SessionRow[] {
  return aggregateSessionRows(projects)
}

export function renderJson(rows: SessionRow[]): string {
  return JSON.stringify(rows, null, 2)
}

type SessionColumnKey = 'started' | 'session' | 'project' | 'provider' | 'models' | 'cost' | 'saved' | 'calls' | 'turns'
type SessionColumn = {
  key: SessionColumnKey
  header: string
  width: number
  minWidth: number
  flex?: number
  right?: boolean
  optional?: boolean
}

export type SessionTableOptions = {
  terminalWidth?: number
}

function defaultTerminalWidth(paths: AppPaths): number {
  const cols = process.stdout.columns
  if (typeof cols === 'number' && cols > 0) return cols
  // The truthy guard keeps `COLUMNS=''` as unset.
  const raw = overrideFor(paths, 'COLUMNS')
  const fromEnv = raw ? Number.parseInt(raw, 10) : NaN
  return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : 120
}

function frameWidth(columns: SessionColumn[]): number {
  // Outer borders, one space on each side of a cell, inner separators.
  return 2 + columns.reduce((sum, col) => sum + col.width + 2, 0) + Math.max(0, columns.length - 1)
}

function fitColumns(columns: SessionColumn[], available: number): SessionColumn[] {
  const fitted = columns.map(col => ({ ...col }))

  for (const key of ['turns', 'saved', 'provider', 'calls'] as SessionColumnKey[]) {
    if (frameWidth(fitted) <= available) break
    const index = fitted.findIndex(col => col.key === key && col.optional)
    if (index >= 0) fitted.splice(index, 1)
  }

  while (frameWidth(fitted) > available) {
    const shrinkable = fitted
      .filter(col => col.width > col.minWidth)
      .sort((a, b) => (b.flex ?? 0) - (a.flex ?? 0) || b.width - a.width)
    const col = shrinkable[0]
    if (!col) break
    col.width--
  }
  return fitted
}

function truncate(value: string, width: number): string {
  if (value.length <= width) return value
  if (width <= 1) return value.slice(0, width)
  return value.slice(0, width - 1) + '\u2026'
}

export function cleanSessionProjectLabel(raw: string): string {
  const normalized = raw.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (!normalized) return 'Unknown'

  if (normalized.startsWith('/')) {
    const parts = normalized.split('/').filter(Boolean)
    if (normalized === '/private/tmp' || normalized === '/tmp') return 'Temporary'
    return parts.at(-1) || 'Unknown'
  }

  // Claude stores the cwd as a lossy slug (-Users-alex-Projects-acme-app). Strip the home prefix so the username is
  // never shown.
  let label = normalized.replace(/^-?Users-[^-]+-/, '')
  label = label.replace(/^(Projects|Developer|Documents|Desktop|Downloads)-/, '')
  if (label === 'private-tmp' || label === '-private-tmp') return 'Temporary'

  const worktreeMarker = label.match(/(?:--|-\.claude-|-)(?:claude-)?worktrees-/)
  if (worktreeMarker?.index !== undefined) {
    const base = label.slice(0, worktreeMarker.index)
    let branch = label.slice(worktreeMarker.index + worktreeMarker[0].length)
    const baseParts = base.split('-').filter(Boolean)
    const repo = baseParts.at(-1) || base
    if (branch.startsWith('agent-')) branch = `agent ${branch.slice(6, 14)}`
    return branch ? `${repo} · ${branch}` : repo
  }

  // Worktree folding often repeats the repository name (Projects/eywa/eywa).
  const parts = label.split('-').filter(Boolean)
  if (parts.length >= 2 && parts.at(-1) === parts.at(-2)) return parts.at(-1)!
  return label || 'Unknown'
}

export function shortSessionId(value: string): string {
  const id = value.trim()
  if (id.startsWith('agent-')) return `Agent ${id.slice(6, 14)}`
  if (id.startsWith('rollout-')) {
    const tail = id.match(/([0-9a-f]{8})-[0-9a-f-]{27,}$/i)?.[1]
    return `Codex ${tail ?? id.slice(-8)}`
  }
  if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id)) return `${id.slice(0, 8)}\u2026${id.slice(-4)}`
  return id.length > 24 ? `${id.slice(0, 12)}\u2026${id.slice(-6)}` : id || 'Unknown session'
}

export function sessionDisplayName(row: SessionRow): string {
  return row.title.trim() || shortSessionId(row.sessionId)
}

export function sessionModelLabel(models: string[]): string {
  const visible = models.filter(model => model !== '<synthetic>')
  return (visible.length > 0 ? visible : models).map(getShortModelName).join(', ') || 'Unknown'
}

function cellValue(row: SessionRow, key: SessionColumnKey): string {
  switch (key) {
    case 'started':
      return row.startedAt ? row.startedAt.replace('T', ' ').slice(0, 16) : '-'
    case 'session':
      return sessionDisplayName(row)
    case 'project':
      return cleanSessionProjectLabel(row.project)
    case 'provider':
      return row.provider
    case 'models':
      return sessionModelLabel(row.models)
    case 'cost':
      return `$${row.cost.toFixed(2)}`
    case 'saved':
      return `$${row.savingsUSD.toFixed(2)}`
    case 'calls':
      return row.calls.toLocaleString('en-US')
    case 'turns':
      return row.turns.toLocaleString('en-US')
  }
}

export function renderTable(rows: SessionRow[], opts: SessionTableOptions, paths: AppPaths): string {
  const sorted = [...rows].sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  const hasSavings = sorted.some(row => row.savingsUSD > 0)
  const allColumns: SessionColumn[] = [
    { key: 'started', header: 'Started', width: 16, minWidth: 10 },
    { key: 'session', header: 'Session', width: 30, minWidth: 12, flex: 3 },
    { key: 'project', header: 'Project', width: 24, minWidth: 10, flex: 2 },
    { key: 'provider', header: 'Provider', width: 9, minWidth: 8, optional: true },
    { key: 'models', header: 'Models', width: 22, minWidth: 10, flex: 2 },
    { key: 'cost', header: 'Cost', width: 9, minWidth: 7, right: true },
    ...(hasSavings
      ? [{ key: 'saved' as const, header: 'Saved', width: 9, minWidth: 7, right: true, optional: true }]
      : []),
    { key: 'calls', header: 'Calls', width: 7, minWidth: 5, right: true, optional: true },
    { key: 'turns', header: 'Turns', width: 7, minWidth: 5, right: true, optional: true },
  ]
  const available = Math.max(60, opts.terminalWidth ?? defaultTerminalWidth(paths))
  const columns = fitColumns(allColumns, available)
  const values = sorted.map(row => columns.map(col => cellValue(row, col.key)))
  for (let i = 0; i < columns.length; i++) {
    const col = columns[i]!
    const longest = Math.max(col.header.length, ...values.map(row => row[i]?.length ?? 0))
    const spare = available - frameWidth(columns)
    const wanted = Math.max(0, Math.min(longest - col.width, spare))
    col.width += wanted
  }

  const border = (left: string, middle: string, right: string): string =>
    left + columns.map(col => '\u2500'.repeat(col.width + 2)).join(middle) + right
  const line = (cells: string[]): string =>
    '\u2502' +
    columns
      .map((col, i) => {
        const value = truncate(cells[i] ?? '', col.width)
        const padding = ' '.repeat(Math.max(0, col.width - value.length))
        return ` ${col.right ? padding + value : value + padding} `
      })
      .join('\u2502') +
    '\u2502'

  const totalCost = sorted.reduce((sum, row) => sum + row.cost, 0)
  const footer = `${sorted.length.toLocaleString('en-US')} sessions  \u2022  $${totalCost.toFixed(2)} total  \u2022  newest first`
  return [
    border('\u250c', '\u252c', '\u2510'),
    line(columns.map(col => col.header)),
    border('\u251c', '\u253c', '\u2524'),
    ...values.map(line),
    border('\u2514', '\u2534', '\u2518'),
    footer,
  ].join('\n')
}

export type {
  ChildFold,
  PrAttribution,
  PrContribution,
  PrRow,
  PrTotals,
  ResolvedChild,
  SessionPrAttribution,
  SubagentAttribution,
} from '@watchtower/core/analytics/attribution/pr-attribution'
export {
  allocateEven,
  attributeSessionPrSpend,
  buildSubagentIndex,
  resolveSubagentAttribution,
  sessionIdentity,
  shortenPrUrl,
} from '@watchtower/core/analytics/attribution/pr-attribution'

export function buildPrAttribution(sessions: SessionSummary[], anchors: SessionSummary[] = []): PrAttribution {
  return buildPrAttributionFromSummaries(sessions, anchors, captureModelPricingCatalogue())
}

export function aggregateByPr(sessions: SessionSummary[], anchors: SessionSummary[] = []): PrRow[] {
  return buildPrAttribution(sessions, anchors).rows
}

export function prLinkedTotals(sessions: SessionSummary[], anchors: SessionSummary[] = []): PrTotals {
  return buildPrAttribution(sessions, anchors).totals
}

export type BranchRow = {
  // `null` is spend from before the session's first observed branch.
  branch: string | null
  cost: number
  calls: number
  sessions: number
}

// A turn stores its branch only when it changes, so the last seen one is carried forward.
// A session counts toward every branch it touched: never sum the rows into a total.
export function aggregateByBranch(projects: ProjectSummary[]): BranchRow[] {
  const byBranch = new Map<string | null, { cost: number; calls: number; sessions: Set<string> }>()
  for (const project of projects) {
    for (const session of project.sessions) {
      // Skips sessions that never observed a branch (only Claude records them), which would otherwise swamp the
      // null row. `everHadBranch` is set before date filtering.
      if (!session.everHadBranch && !session.turns.some(turn => turn.gitBranch)) continue
      let current: string | null = null
      for (const turn of session.turns) {
        if (turn.gitBranch) current = turn.gitBranch
        if (turn.assistantCalls.length === 0) continue
        const turnCost = turn.assistantCalls.reduce((sum, call) => sum + call.costUSD, 0)
        const row = byBranch.get(current) ?? { cost: 0, calls: 0, sessions: new Set<string>() }
        row.cost += turnCost
        row.calls += turn.assistantCalls.length
        row.sessions.add(session.sessionId)
        byBranch.set(current, row)
      }
    }
  }
  return [...byBranch.entries()]
    .map(([branch, d]) => ({ branch, cost: d.cost, calls: d.calls, sessions: d.sessions.size }))
    .sort((a, b) => b.cost - a.cost)
}
