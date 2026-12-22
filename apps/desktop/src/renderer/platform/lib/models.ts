import type { AuditRow, ModelReportRow } from '@watchtower/shared/schemas/models'

export { formatConverted, formatUsd } from '@/renderer/platform/lib/currency'

import type { ModelTaskGroup } from '@watchtower/shared/schemas/renderer'
export type { ModelTaskGroup }

/** Copy of the pipeline's `CATEGORY_LABELS`, which renderer code cannot import. */
export const CATEGORY_LABELS: Record<string, string> = {
  coding: 'Coding',
  debugging: 'Debugging',
  feature: 'Feature Dev',
  refactoring: 'Refactoring',
  testing: 'Testing',
  exploration: 'Exploration',
  planning: 'Planning',
  delegation: 'Delegation',
  git: 'Git Ops',
  'build/deploy': 'Build/Deploy',
  conversation: 'Conversation',
  brainstorming: 'Brainstorming',
  general: 'General',
}

/** Unknown categories show raw; null shows "General". */
export function categoryLabel(category: string | null | undefined): string {
  if (category === null || category === undefined) return 'General'
  return CATEGORY_LABELS[category] ?? category
}

/** Nothing was billed and nothing was avoided (ADR 0010). */
export function isUnpriced(row: { costUSD: number; savingsUSD: number }): boolean {
  return row.costUSD === 0 && row.savingsUSD === 0
}

/** 1_842 → "1.8K", 184_000 → "184K", 1_200_000 → "1.2M". */
export function formatCompact(n: number): string {
  if (!Number.isFinite(n)) return '—'
  if (n === 0) return '0'
  const abs = Math.abs(n)
  if (abs < 1_000) return String(Math.round(n))
  if (abs < 1_000_000) return `${trim(n / 1_000)}K`
  if (abs < 1_000_000_000) return `${trim(n / 1_000_000)}M`
  return `${trim(n / 1_000_000_000)}B`
}

// Drops a trailing ".0".
function trim(v: number): string {
  const s = v.toFixed(1)
  return s.endsWith('.0') ? s.slice(0, -2) : s
}

export function providerTitle(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1)
}

/**
 * Estimated without a live price, or when the cost diverges from rate x tokens. The rates already include overrides,
 * aliases and the context tier, so a gap comes from calls priced differently: the fast-mode multiplier, the 1-hour
 * cache rate, or a bucket straddling a tier threshold.
 */
export function isAuditEstimated(row: AuditRow): boolean {
  if (!row.rates) return true
  return Math.abs(row.cost.recomputedTotalUSD - row.attributedCostUSD) > 0.005
}

export function groupTaskRows(rows: ModelReportRow[]): ModelTaskGroup[] {
  const groups = new Map<string, ModelTaskGroup>()
  for (const row of rows) {
    const key = `${row.provider}\u0000${row.model}`
    const group = groups.get(key)
    if (group) group.rows.push(row)
    else
      groups.set(key, {
        provider: row.provider,
        model: row.model,
        modelDisplayName: row.modelDisplayName,
        rows: [row],
      })
  }
  return [...groups.values()]
}

export function sumGroup(group: ModelTaskGroup): { calls: number; costUSD: number; savingsUSD: number } {
  return {
    calls: group.rows.reduce((sum, row) => sum + row.calls, 0),
    costUSD: group.rows.reduce((sum, row) => sum + row.costUSD, 0),
    savingsUSD: group.rows.reduce((sum, row) => sum + row.savingsUSD, 0),
  }
}
