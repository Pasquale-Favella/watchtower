import type { CoachHarnessRow } from '@watchtower/shared/schemas/agents'

export function statusLabel(status: CoachHarnessRow['status']): string {
  return {
    ready: 'Ready',
    warning: 'Needs attention',
    error: 'Unavailable',
    pending: 'Checking…',
    disabled: 'Disabled',
  }[status]
}
