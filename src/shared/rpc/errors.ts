import * as Schema from 'effect/Schema'

import { LedgerUnavailable } from '@/shared/schemas/ledger-status.js'

/** Safe failures exposed by analytics RPC handlers. Keep details independent of
 * storage, filesystem paths, credentials, SQL and runtime stack traces. */
export class AnalyticsRpcError extends Schema.TaggedError<AnalyticsRpcError>()('AnalyticsRpcError', {
  code: Schema.Literals(['invalid-request', 'unavailable', 'query-failed']),
  message: Schema.Literals(['Invalid analytics request', 'Analytics service unavailable', 'Analytics query failed']),
}) {}

/** Safe failures exposed by configuration RPC handlers. */
export class ConfigRpcError extends Schema.TaggedError<ConfigRpcError>()('ConfigRpcError', {
  code: Schema.Literals(['invalid-request', 'unavailable', 'command-failed', 'conflict']),
  message: Schema.Literals([
    'Invalid configuration request',
    'Configuration service unavailable',
    'Configuration command failed',
    'Configuration conflict',
  ]),
}) {}

/** A ledger-backed call failed: its own fixed error, or the ledger is damaged or being rebuilt. */
export const AnalyticsCallError = Schema.Union([AnalyticsRpcError, LedgerUnavailable])
export type AnalyticsCallError = AnalyticsRpcError | LedgerUnavailable

/** A configuration call failed: its own fixed error, or the ledger that stores the configuration is unavailable. */
export const ConfigCallError = Schema.Union([ConfigRpcError, LedgerUnavailable])
export type ConfigCallError = ConfigRpcError | LedgerUnavailable
