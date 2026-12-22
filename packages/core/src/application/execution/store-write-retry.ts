import type { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'

/** Attempts after the first; with the backoff they span under a second. */
const TRANSIENT_RETRIES = 4

/** Any other code is the store's final answer and would repeat. */
export const isTransientStoreError = (error: WorkspaceStoreError): boolean =>
  error.code === 'database-unavailable' || error.code === 'worker-overloaded'

/**
 * Only for writes keyed by their own command id: an attempt whose answer was lost has already
 * committed, and the retry must not write twice. Once `stopping`, the failure goes through at once
 * so shutdown never waits.
 */
export const retryTransientStoreWrite = <A, R>(
  write: Effect.Effect<A, WorkspaceStoreError, R>,
  stopping: Effect.Effect<boolean>,
): Effect.Effect<A, WorkspaceStoreError, R> =>
  Effect.retry(write, {
    while: error => (isTransientStoreError(error) ? Effect.map(stopping, value => !value) : false),
    times: TRANSIENT_RETRIES,
    schedule: Schedule.exponential('50 millis'),
  })
