import type { OverviewPayload } from '@watchtower/shared/schemas/overview'

import { type ActiveCurrency, formatConverted } from '@/renderer/platform/lib/currency'

/** For a `YYYY-MM-DD` key ("Jul 3"). */
export function formatChartDate(dateKey: string): string {
  const [year, month, day] = dateKey.split('-').map(Number)
  return new Date(year, (month ?? 1) - 1, day ?? 1).toLocaleString('en-US', { month: 'short', day: 'numeric' })
}

export function formatChartValue(n: number, currency: ActiveCurrency): string {
  return formatConverted(n, currency).replace(/\.\d+$/, '')
}

/** Last 7 days against the prior 7. Null without enough history, so callers hide the badge. */
export function spendTrend(daily: OverviewPayload['daily']): number | null {
  if (daily.length < 14) return null
  const last = daily.slice(-7).reduce((s, d) => s + d.costUSD, 0)
  const prev = daily.slice(-14, -7).reduce((s, d) => s + d.costUSD, 0)
  if (prev <= 0) return last > 0 ? 1 : null
  return (last - prev) / prev
}
