import type { ProviderOption, Theme } from '@watchtower/shared/schemas/renderer'
export type { ProviderOption, Theme }

function titleCase(id: string): string {
  return id.charAt(0).toUpperCase() + id.slice(1)
}

/** Only providers detected on this machine; "All providers" is always first. */
export function providerOptionsFromDetected(detectedNames: string[]): ProviderOption[] {
  const unique = Array.from(new Set(detectedNames)).sort((a, b) => a.localeCompare(b))
  return [{ value: 'all', label: 'All providers' }, ...unique.map(name => ({ value: name, label: titleCase(name) }))]
}

export function buildScopeCaption(periodLabel: string, providerLabel: string, configLabel?: string): string {
  const parts = [periodLabel, providerLabel]
  if (configLabel) parts.push(configLabel)
  return parts.join(' · ')
}

/** Renderer copy of CADENCE_OPTIONS (core/domain/sessions/cadence.ts), which it cannot import. Keep in sync by hand. */
export const CADENCE_UI_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'manual', label: 'Manual' },
  { value: '30s', label: '30 seconds' },
  { value: '1m', label: '1 minute' },
  { value: '3m', label: '3 minutes' },
  { value: '5m', label: '5 minutes' },
  { value: '10m', label: '10 minutes' },
]

/** An explicit saved preference wins; otherwise the app follows the OS. */
export function resolveThemeMode(savedTheme: string | null): Theme {
  if (savedTheme === 'dark' || savedTheme === 'light' || savedTheme === 'system') return savedTheme
  return 'system'
}

/** `system` defers to the OS. */
export function themeIsDark(mode: Theme, prefersDark: boolean): boolean {
  if (mode === 'dark') return true
  if (mode === 'light') return false
  return prefersDark
}
