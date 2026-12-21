import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Cause from 'effect/Cause'

/** Shutdown writes one interrupt or fence per Run; this bounds how many are in flight at once. */
export const SHUTDOWN_CONCURRENCY = 8

export interface ShutdownBudget {
  /** How long admitted operations and running workers get to finish on their own. */
  readonly drainMs: number
  /** What is left for cleanup after the drain: the whole of it when the drain finished in time. */
  readonly forcedCleanupMs: number
  /** After a drain overrun: the share for fencing Runs and interrupting fibers. */
  readonly forcedFiberMs: number
  /** After a drain overrun: the share for closing the owned resources. */
  readonly forcedScopeMs: number
}

/** Splits the close deadline: two thirds to drain, the last third to forced cleanup. Every share is at least 1 ms. */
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

/** A Run whose dispatch already settled has nothing left to interrupt, so the store's refusal is not a stop failure. */
export const isSettledDispatchRefusal = (cause: Cause.Cause<unknown>): boolean => {
  const error = cause.reasons.find(Cause.isFailReason)?.error
  return error instanceof WorkspaceStoreError && error.code === 'invalid-transition'
}
