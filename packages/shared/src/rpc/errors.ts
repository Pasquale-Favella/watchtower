import * as Schema from 'effect/Schema'

import { LedgerUnavailable } from '../schemas/ledger-status.js'

/** Must never carry storage details, paths, credentials, SQL or stack traces. */
export class AnalyticsRpcError extends Schema.TaggedError<AnalyticsRpcError>()('AnalyticsRpcError', {
  code: Schema.Literals(['invalid-request', 'unavailable', 'query-failed']),
  message: Schema.Literals(['Invalid analytics request', 'Analytics service unavailable', 'Analytics query failed']),
}) {}

export class ConfigRpcError extends Schema.TaggedError<ConfigRpcError>()('ConfigRpcError', {
  code: Schema.Literals(['invalid-request', 'unavailable', 'command-failed', 'conflict']),
  message: Schema.Literals([
    'Invalid configuration request',
    'Configuration service unavailable',
    'Configuration command failed',
    'Configuration conflict',
  ]),
}) {}

export const AnalyticsCallError = Schema.Union([AnalyticsRpcError, LedgerUnavailable])
export type AnalyticsCallError = AnalyticsRpcError | LedgerUnavailable

export const ConfigCallError = Schema.Union([ConfigRpcError, LedgerUnavailable])
export type ConfigCallError = ConfigRpcError | LedgerUnavailable
