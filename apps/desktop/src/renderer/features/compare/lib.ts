import type { CompareFormatFn } from '@watchtower/shared/schemas/compare'

import { type ActiveCurrency, formatUsd } from '@/renderer/platform/lib/currency'
import { formatCompact } from '@/renderer/platform/lib/models'

/** ADR 0008 */
export function compareValue(value: number | null, fn: CompareFormatFn, currency: ActiveCurrency): string {
  if (value === null) return '—'
  switch (fn) {
    case 'cost':
      return formatUsd(value, currency)
    case 'percent':
      return `${value.toFixed(0)}%`
    case 'decimal':
      return value.toFixed(2)
    case 'compact':
      return formatCompact(value)
    case 'number':
      return Math.round(value).toLocaleString('en-US')
  }
}
