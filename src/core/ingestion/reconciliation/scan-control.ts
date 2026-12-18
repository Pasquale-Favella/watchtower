import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

/** Typed abort outcome of a scan. scan:abort itself interrupts the scan fiber;
 * the worker reports that interruption with this error. */
export class ScanAbortedError extends Schema.TaggedError<ScanAbortedError>()('ScanAbortedError', {
  message: Schema.String,
}) {}

export function abortedScanError(): ScanAbortedError {
  return new ScanAbortedError({ message: 'scan aborted' })
}

export function isScanAbortedError(error: unknown): error is ScanAbortedError {
  return (
    error instanceof ScanAbortedError ||
    (typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'ScanAbortedError')
  )
}

const isNotScanAborted = <E>(error: E): error is Exclude<E, ScanAbortedError> => !isScanAbortedError(error)

/** Recovers every failure with `f` except a scan abort, which fails through untouched so the scan stops. */
export const catchUnlessScanAborted =
  <E, A2, E2 = never, R2 = never>(f: (error: Exclude<E, ScanAbortedError>) => Effect.Effect<A2, E2, R2>) =>
  <A, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A | A2, ScanAbortedError | E2, R | R2> =>
    // A scan abort is the only failure catchIf leaves, which TypeScript cannot see through a generic E.
    Effect.catchIf(self, isNotScanAborted, f) as Effect.Effect<A | A2, ScanAbortedError | E2, R | R2>

export function hasScanAbortCause<E>(cause: Cause.Cause<E>): boolean {
  return cause.reasons.some(reason => Cause.isFailReason(reason) && isScanAbortedError(reason.error))
}

/** Cache writers may recover only when every cause is a typed, non-abort failure. */
export function isRecoverableScanFailureCause<E>(cause: Cause.Cause<E>, isRecoverable: (error: E) => boolean): boolean {
  return (
    cause.reasons.length > 0 &&
    cause.reasons.every(
      reason => Cause.isFailReason(reason) && !isScanAbortedError(reason.error) && isRecoverable(reason.error),
    )
  )
}
