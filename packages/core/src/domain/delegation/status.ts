import type { DelegationSettledStatus, DelegationStatus } from '@watchtower/shared/schemas/delegation'
import type { AgentRunStatus } from '@watchtower/shared/schemas/execution'

const SETTLED: ReadonlySet<DelegationStatus> = new Set<DelegationStatus>([
  'completed',
  'failed',
  'interrupted',
  'cancelled',
  'uncertain',
])

export const isSettledDelegationStatus = (status: DelegationStatus): status is DelegationSettledStatus =>
  SETTLED.has(status)

/**
 * A null `runStatus` means the child has no Run yet. An interrupt the parent requested reads as
 * `cancelled`, not as a failure.
 */
export function delegationStatusFromRun(input: {
  readonly runStatus: AgentRunStatus | null
  readonly cancelRequested: boolean
  readonly pendingRequest: boolean
}): DelegationStatus {
  switch (input.runStatus) {
    case null:
    case 'queued':
      return 'queued'
    case 'starting':
    case 'running':
    case 'interruptRequested':
      return input.pendingRequest ? 'waiting' : 'running'
    case 'awaitingInput':
      return 'waiting'
    case 'completed':
      return 'completed'
    case 'interrupted':
      return input.cancelRequested ? 'cancelled' : 'interrupted'
    case 'failed':
      return 'failed'
    case 'uncertain':
    case 'recoveryRequired':
      return 'uncertain'
  }
}
