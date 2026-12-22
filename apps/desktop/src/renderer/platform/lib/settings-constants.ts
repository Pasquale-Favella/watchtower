export const DEFAULT_PERIOD_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: '7D' },
  { value: '30days', label: '30D' },
  { value: 'all', label: '6M' },
  { value: 'lifetime', label: 'Life' },
]

export const DEFAULT_PERIOD_VALUES: ReadonlyArray<string> = DEFAULT_PERIOD_OPTIONS.map(option => option.value)

/** Shared so UI captions and the MCP briefing never drift (ADR 0020). */
export { PERIOD_LABELS } from '@watchtower/shared/lib/period-labels'
