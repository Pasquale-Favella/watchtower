import type { CoachHarnessRow } from '@/shared/schemas/agents.js'

/** The words for a harness connection status, shared by the status dot and the model picker's connection rail. */
export function statusLabel(status: CoachHarnessRow['status']): string {
  return {
    ready: 'Ready',
    warning: 'Needs attention',
    error: 'Unavailable',
    pending: 'Checking…',
    disabled: 'Disabled',
  }[status]
}
