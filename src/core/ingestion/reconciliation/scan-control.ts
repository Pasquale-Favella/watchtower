import * as Cause from 'effect/Cause'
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
