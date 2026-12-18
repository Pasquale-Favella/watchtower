import { isRecoverableScanFailureCause } from '@watchtower/core/ingestion/reconciliation/scan-control'
import type * as Cause from 'effect/Cause'

/** True only for typed, non-abort cache failures that callers may safely ignore. */
export function isRecoverableCacheFailure(cause: Cause.Cause<Error>): boolean {
  return isRecoverableScanFailureCause(cause, () => true)
}
