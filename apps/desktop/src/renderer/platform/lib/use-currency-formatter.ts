import { useAtomValue } from '@effect/atom-react'

import { activeCurrencyAtom } from '@/renderer/platform/atoms/settings-atoms'
import { formatConverted, formatUsd } from '@/renderer/platform/lib/currency'

/** Changing currency repaints views without reloading the USD analytics. */
export function useCurrencyFormatter() {
  const currency = useAtomValue(activeCurrencyAtom)
  return {
    currency,
    formatUsd: (amount: number) => formatUsd(amount, currency),
    formatConverted: (amount: number) => formatConverted(amount, currency),
  }
}
