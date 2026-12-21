import type { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'

/** Attempts after the first one. With the backoff below they span under a second. */
const TRANSIENT_RETRIES = 4

/**
 * A store failure the next attempt may not meet: the database, or the worker in front of it, could not serve this one
 * request. Every other code is the store's answer and would repeat.
 */
export const isTransientStoreError = (error: WorkspaceStoreError): boolean =>
  error.code === 'database-unavailable' || error.code === 'worker-overloaded'

/**
 * Retries an idempotent store write that failed transiently, then lets the last failure through. Only a write keyed by
 * its own command id may go through here: an attempt whose answer was lost has already committed, and the retry reads
 * that commit back instead of writing twice.
 *
 * `stopping` is read before each retry. Once the owner is stopping (the store is being replaced, or the app quits),
 * the failure goes through at once, so shutdown never waits on a write that cannot land.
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
