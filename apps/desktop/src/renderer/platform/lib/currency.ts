import type { ActiveCurrency } from '@watchtower/shared/schemas/fx'

export type { ActiveCurrency } from '@watchtower/shared/schemas/fx'

export function formatUsd(n: number, currency: ActiveCurrency): string {
  return formatConverted(n * currency.rate, currency)
}

export function formatConverted(n: number, currency: ActiveCurrency): string {
  const finite = Number.isFinite(n) ? n : 0
  return `${currency.symbol}${finite.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
