/**
 * Shared by the UI and the MCP briefing so the agent sees the same data-window label as the user
 * (ADR 0020).
 */
export const PERIOD_LABELS: Record<string, string> = {
  today: 'Today',
  week: 'Last 7 days',
  '30days': 'Last 30 days',
  all: 'Last 6 months',
  lifetime: 'Lifetime',
}
