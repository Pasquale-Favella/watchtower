import { isRecoverableScanFailureCause } from '@watchtower/core/ingestion/reconciliation/scan-control'
import type * as Cause from 'effect/Cause'

export function isRecoverableCacheFailure(cause: Cause.Cause<Error>): boolean {
  return isRecoverableScanFailureCause(cause, () => true)
}
