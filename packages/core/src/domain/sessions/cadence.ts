import type { CadenceOption } from '@watchtower/shared/schemas/cadence'

export type { CadenceOption } from '@watchtower/shared/schemas/cadence'

export const CADENCE_OPTIONS: readonly CadenceOption[] = [
  { value: 'manual', label: 'Manual', ms: null },
  { value: '30s', label: '30 seconds', ms: 30_000 },
  { value: '1m', label: '1 minute', ms: 60_000 },
  { value: '3m', label: '3 minutes', ms: 180_000 },
  { value: '5m', label: '5 minutes', ms: 300_000 },
  { value: '10m', label: '10 minutes', ms: 600_000 },
]

export const DEFAULT_CADENCE = '1m'

export function isValidCadence(value: string): boolean {
  return CADENCE_OPTIONS.some(o => o.value === value)
}

/** Null means manual: no timer. An unknown stored value falls back to the default. */
export function resolveCadenceMs(value: string): number | null {
  const option = CADENCE_OPTIONS.find(o => o.value === value)
  if (option) return option.ms
  return resolveCadenceMs(DEFAULT_CADENCE)
}
