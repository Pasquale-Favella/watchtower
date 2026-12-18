import * as Cause from 'effect/Cause'
import * as Schema from 'effect/Schema'
import * as SqlError from 'effect/sql/SqlError'

import { WorkerRpcError } from '@watchtower/shared/rpc/worker'
import { CurrencyCommandValidationError } from '@watchtower/core/application/commands/currency-commands'
import { LedgerConfigValidationError } from '@watchtower/core/application/commands/ledger-config-commands'
import { ScanAbortedError } from '@watchtower/core/ingestion/reconciliation/scan-control'
import { UnsupportedLedgerSchemaVersion } from '@watchtower/infrastructure/sqlite/ledger-initialization'
import { DamagedDatabase } from '@watchtower/infrastructure/sqlite/owned-store'

export type WorkerRpcFallbackCode = Extract<
  WorkerRpcError['code'],
  'query-failed' | 'command-failed' | 'initialization-failed' | 'unavailable'
>

/** A request reached a db-worker context that has already started closing. */
export class DbWorkerShuttingDownError extends Schema.TaggedError<DbWorkerShuttingDownError>()(
  'DbWorkerShuttingDownError',
  { message: Schema.Literal('db-worker is shutting down') },
) {
  static make(): DbWorkerShuttingDownError {
    return new DbWorkerShuttingDownError({ message: 'db-worker is shutting down' })
  }
}

function classifyFailure(error: unknown): WorkerRpcError['code'] | undefined {
  if (error instanceof UnsupportedLedgerSchemaVersion) return 'unsupported-schema-version'
  if (error instanceof DamagedDatabase) return 'database-damaged'
  if (Schema.isSchemaError(error)) return 'invalid-stored-data'
  if (error instanceof LedgerConfigValidationError || error instanceof CurrencyCommandValidationError) {
    return 'invalid-request'
  }
  if (error instanceof ScanAbortedError) return 'cancelled'
  if (error instanceof DbWorkerShuttingDownError) return 'shutting-down'

  if (SqlError.isSqlError(error)) {
    switch (error.reason._tag) {
      case 'ConnectionError':
        return 'database-unavailable'
      case 'AuthenticationError':
      case 'AuthorizationError':
        return 'database-access-denied'
      case 'SqlSyntaxError':
        return 'database-query-invalid'
      default:
        return 'database-operation-failed'
    }
  }
  return undefined
}

/** Validation messages main classified by text; the typed validation errors carry the same text. */
const safeValidationMessages = new Set([
  'model and alias target must be non-empty strings',
  'model must be a non-empty string',
  'prices must be non-negative numbers',
  'invalid ISO 4217 currency code',
])

/**
 * The untyped fallback: a path that still fails with a plain interruption or
 * one of these fixed messages reports a cancel, a shutdown or an invalid request,
 * never a generic failure.
 * Typed classification always runs first.
 */
function classifyUntypedFailure(error: unknown): WorkerRpcError['code'] | undefined {
  if (!(error instanceof Error)) return undefined
  if (safeValidationMessages.has(error.message)) return 'invalid-request'
  if (error.message === 'scan aborted' || error.message === 'All fibers interrupted without error') return 'cancelled'
  if (error.message === 'db-worker is shutting down') return 'shutting-down'
  return undefined
}

function classifyCause(cause: Cause.Cause<unknown>): WorkerRpcError | WorkerRpcError['code'] | undefined {
  for (const reason of cause.reasons) {
    if (!Cause.isFailReason(reason)) continue
    if (reason.error instanceof WorkerRpcError) return reason.error
    const code = classifyFailure(reason.error)
    if (code !== undefined) return code
  }
  for (const reason of cause.reasons) {
    if (Cause.isInterruptReason(reason)) return 'cancelled'
    if (!Cause.isFailReason(reason)) continue
    const code = classifyUntypedFailure(reason.error)
    if (code !== undefined) return code
  }
  return undefined
}

/**
 * Convert a worker failure into the deliberately small, safe RPC error
 * vocabulary. Error text, causes, SQL, paths and request values never cross
 * the worker boundary.
 */
export function workerRpcError(error: unknown, fallbackCode: WorkerRpcFallbackCode): WorkerRpcError {
  if (error instanceof WorkerRpcError) return error
  const classified = Cause.isCause(error)
    ? classifyCause(error)
    : (classifyFailure(error) ?? classifyUntypedFailure(error))
  if (classified instanceof WorkerRpcError) return classified
  const code = classified

  return new WorkerRpcError({
    code: code ?? fallbackCode,
    message: 'The database worker operation failed.',
  })
}
