import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Cause from 'effect/Cause'

export const SHUTDOWN_CONCURRENCY = 8

export interface ShutdownBudget {
  readonly drainMs: number
  readonly forcedCleanupMs: number
  readonly forcedFiberMs: number
  readonly forcedScopeMs: number
}

/** Two thirds to drain, the last third to forced cleanup; every share is at least 1 ms. */
export const shutdownBudget = (closeDeadlineMs: number): ShutdownBudget => {
  const forcedCleanupMs = Math.max(1, Math.ceil(closeDeadlineMs / 3))
  const forcedFiberMs = Math.max(1, Math.floor(forcedCleanupMs / 2))
  return {
    drainMs: Math.max(1, closeDeadlineMs - forcedCleanupMs),
    forcedCleanupMs,
    forcedFiberMs,
    forcedScopeMs: Math.max(1, forcedCleanupMs - forcedFiberMs),
  }
}

/** A settled dispatch has nothing left to interrupt, so the refusal is not a stop failure. */
export const isSettledDispatchRefusal = (cause: Cause.Cause<unknown>): boolean => {
  const error = cause.reasons.find(Cause.isFailReason)?.error
  return error instanceof WorkspaceStoreError && error.code === 'invalid-transition'
}
