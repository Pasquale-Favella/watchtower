import type * as Cause from 'effect/Cause'

import { isRecoverableScanFailureCause } from '@/core/ingestion/reconciliation/scan-control.js'

/** True only for typed, non-abort cache failures that callers may safely ignore. */
export function isRecoverableCacheFailure(cause: Cause.Cause<Error>): boolean {
  return isRecoverableScanFailureCause(cause, () => true)
}
