import { ExecutionServiceError } from '@watchtower/core/application/execution/execution-service-error'
import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'

/** A failed worker generation is replaced in about a second, so this is not logged as a fault. */
export const isReacquiring = (error: unknown): boolean =>
  error instanceof ExecutionServiceError && error.reason === 'service-stopped'

/**
 * Waits about three seconds at most for the next generation; after that the renderer's next poll
 * asks again.
 */
export const awaitReacquired = <A, E, R>(read: Effect.Effect<A, E, R>) =>
  Effect.retry(read, { while: isReacquiring, times: 5, schedule: Schedule.exponential('100 millis') })
