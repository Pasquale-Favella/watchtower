import { DEFAULT_PERIOD_VALUES } from '@/renderer/platform/lib/settings-constants'

const DEFAULT_PERIOD_KEY = 'watchtower:defaultPeriod'

/** A stale or corrupt value, or `null` storage, falls back. */
export function readStoredDefaultPeriod(storage: Pick<Storage, 'getItem'> | null, fallback: string): string {
  try {
    const saved = storage?.getItem(DEFAULT_PERIOD_KEY)
    if (saved && DEFAULT_PERIOD_VALUES.includes(saved)) return saved
  } catch {
    /* storage can be unavailable — fall through to the fallback */
  }
  return fallback
}

export function writeStoredDefaultPeriod(storage: Pick<Storage, 'setItem'> | null, value: string): void {
  if (!DEFAULT_PERIOD_VALUES.includes(value)) return
  try {
    storage?.setItem(DEFAULT_PERIOD_KEY, value)
  } catch {
    /* storage can be unavailable in hardened contexts; setting is best-effort */
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

/** '' means not provided; anything but a positive finite number is 'invalid'. */
export function parseRate(raw: string): number | undefined | 'invalid' {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  const value = Number(trimmed)
  if (!Number.isFinite(value) || value <= 0) return 'invalid'
  return value
}

export type PricingValidation =
  | { ok: true; model: string; inputPricePerMillion: number; outputPricePerMillion: number }
  | { ok: false; error: string }

export function validatePricing(modelRaw: string, inputRaw: string, outputRaw: string): PricingValidation {
  if (!modelRaw.trim()) return { ok: false, error: 'Enter a model name.' }
  const input = parseRate(inputRaw)
  const output = parseRate(outputRaw)
  if (input === 'invalid' || output === 'invalid') {
    return { ok: false, error: 'Rates must be positive numbers (USD per 1M tokens).' }
  }
  if (input === undefined || output === undefined) {
    return { ok: false, error: 'Input and output rates are required.' }
  }
  return { ok: true, model: modelRaw.trim(), inputPricePerMillion: input, outputPricePerMillion: output }
}
