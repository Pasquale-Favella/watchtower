import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { cadenceValueSchema } from '../schemas/cadence.js'
import { comparePairSchema, comparePayloadSchema } from '../schemas/compare.js'
import { exportResultSchema } from '../schemas/export.js'
import { activeCurrencySchema, currencyOptionsSchema } from '../schemas/fx.js'
import { pricingRefreshResultSchema, scanStatusSchema, settingsInfoSchema } from '../schemas/ipc.js'
import { ledgerMcpStartupModeSchema } from '../schemas/ledger-mcp.js'
import { ledgerMcpCallsSchema, ledgerMcpScopeResultSchema } from '../schemas/ledger-mcp-results.js'
import { modelAliasSchema, modelsPayloadSchema, priceOverrideSchema } from '../schemas/models.js'
import { optimizePayloadSchema } from '../schemas/optimize.js'
import { overviewPayloadSchema, overviewScopeSchema } from '../schemas/overview.js'
import { pullRequestsPayloadSchema } from '../schemas/pull-requests.js'
import { scanMetadataSchema, scanProgressSchema } from '../schemas/scan.js'
import { skillsDismissalRequestSchema, skillsPayloadSchema, skillsThresholdsSchema } from '../schemas/skills.js'
import { spendPayloadSchema } from '../schemas/spend.js'
import {
  analyticalViewsSchema,
  dashboardViewsSchema,
  projectRowSchema,
  searchHitSchema,
  sessionDetailRequestSchema,
  sessionDetailSchema,
  sessionRowSchema,
} from '../schemas/views.js'
import { yieldPayloadSchema } from '../schemas/yield.js'
import { ledgerMcpCallsRequestSchema } from './ledger-mcp.js'

export const WORKER_REQUEST_CAPACITY = 128

const writable = Schema.mutableKey
const nonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** Causes, paths, SQL and operation arguments must never cross this boundary. */
export class WorkerRpcError extends Schema.TaggedError<WorkerRpcError>()('WorkerRpcError', {
  code: Schema.Literals([
    'not-ready',
    'invalid-request',
    'unavailable',
    'query-failed',
    'command-failed',
    'conflict',
    'cancelled',
    'initialization-failed',
    'shutting-down',
    'unsupported-schema-version',
    'invalid-stored-data',
    'database-unavailable',
    'database-damaged',
    'database-access-denied',
    'database-query-invalid',
    'database-operation-failed',
    'event-overflow',
  ]),
  message: Schema.Literal('The database worker operation failed.'),
  /** Set on an operation failure, so the caller applies earlier events before the rejection. */
  eventSequence: Schema.optional(writable(nonNegativeInt)),
}) {}

/**
 * `eventSequence` is the highest event emitted before the handler completed: the client must apply
 * events up to it before acknowledging the call.
 */
export const workerSuccessSchema = <S extends Schema.ConstraintDecoder<unknown>>(value: S) =>
  Schema.Struct({ value: writable(value), eventSequence: writable(nonNegativeInt) })

export type WorkerRpcSuccess<A> = { readonly value: A; readonly eventSequence: number }

const error = WorkerRpcError
const scopedRequest = Schema.Struct({ scope: overviewScopeSchema })
const compareRequest = Schema.Struct({ scope: overviewScopeSchema, pair: Schema.optional(comparePairSchema) })
const skillsRequest = Schema.Struct({
  scope: overviewScopeSchema,
  thresholds: Schema.optional(skillsThresholdsSchema),
})
const searchRequest = Schema.Struct({ query: Schema.String })
const sessionsFilter = Schema.Struct({
  project: Schema.optional(Schema.String),
  since: Schema.optional(Schema.String),
  until: Schema.optional(Schema.String),
})
const sessionsRequest = Schema.Struct({ filter: Schema.optional(sessionsFilter) })
const modelRequest = Schema.Struct({ model: Schema.String })
const cadenceRequest = Schema.Struct({ value: cadenceValueSchema })
const currencyRequest = Schema.Struct({ code: Schema.String })
const scanStartRequest = Schema.Struct({ provider: Schema.optional(Schema.String) })
const exportRequest = Schema.Struct({ outputPath: Schema.String })
const startupModeRequest = Schema.Struct({ mode: ledgerMcpStartupModeSchema })
const ok = Schema.Struct({ ok: writable(Schema.Literal(true)) })
const nullValue = Schema.Null
const booleanValue = Schema.Boolean
const safeScanFailureMessage = Schema.Literals(['The scan failed.', 'scan aborted'])
const projectRows = Schema.mutable(Schema.Array(projectRowSchema))
const sessionRows = Schema.mutable(Schema.Array(sessionRowSchema))
const aliases = Schema.mutable(Schema.Array(modelAliasSchema))
const priceOverrides = Schema.mutable(Schema.Array(priceOverrideSchema))
const searchHits = Schema.mutable(Schema.Array(searchHitSchema))
const scanResult = Schema.Struct({
  ok: writable(Schema.Boolean),
  aborted: writable(Schema.optional(Schema.Boolean)),
  alreadyRunning: writable(Schema.optional(Schema.Boolean)),
  error: writable(Schema.optional(safeScanFailureMessage)),
})

export const WorkerEventSchema = Schema.Union([
  /**
   * First item of each subscription, with sequence zero: the consumer is registered before
   * readiness is read.
   */
  Schema.Struct({ event: Schema.Literal('worker:events-ready') }),
  Schema.Struct({ event: Schema.Literal('scan:progress'), manual: Schema.Boolean, progress: scanProgressSchema }),
  Schema.Struct({ event: Schema.Literal('scan:error'), manual: Schema.Boolean, message: safeScanFailureMessage }),
  Schema.Struct({ event: Schema.Literal('store:changed'), metadata: scanMetadataSchema }),
  Schema.Struct({ event: Schema.Literal('ledger:reset') }),
  Schema.Struct({ event: Schema.Literal('scan:idle') }),
  Schema.Struct({ event: Schema.Literal('config:changed') }),
  Schema.Struct({ event: Schema.Literal('currency:changed'), currency: activeCurrencySchema }),
  Schema.Struct({
    event: Schema.Literal('oplog'),
    level: Schema.Literals(['debug', 'info', 'warn', 'error']),
    logEvent: Schema.String,
    fields: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number])),
  }),
])
export type WorkerEvent = Schema.Schema.Type<typeof WorkerEventSchema>

/**
 * Zero is reserved for `worker:events-ready`; domain events count up from one for the life of a
 * worker generation.
 */
export const SequencedWorkerEventSchema = Schema.Struct({ sequence: nonNegativeInt, event: WorkerEventSchema })
export type SequencedWorkerEvent = Schema.Schema.Type<typeof SequencedWorkerEventSchema>

const unary = <S extends Schema.ConstraintDecoder<unknown>>(success: S) => ({
  success: workerSuccessSchema(success),
  error,
})

export const WorkerLifecycleRpcs = RpcGroup.make(
  /** Succeeds only after the worker context is initialized. */
  Rpc.make('worker:ready', unary(Schema.Literal(true))),
  Rpc.make('worker:shutdown', unary(nullValue)),
  Rpc.make('worker:events', { success: SequencedWorkerEventSchema, error, stream: true }),
)

export const WorkerQueryRpcs = RpcGroup.make(
  Rpc.make('store:views', unary(Schema.NullOr(dashboardViewsSchema))),
  Rpc.make('store:projects', unary(projectRows)),
  Rpc.make('store:sessions', { payload: sessionsRequest, ...unary(sessionRows) }),
  Rpc.make('store:session', { payload: sessionDetailRequestSchema, ...unary(Schema.NullOr(sessionDetailSchema)) }),
  Rpc.make('store:analytics', unary(Schema.NullOr(analyticalViewsSchema))),
  Rpc.make('overview:query', { payload: scopedRequest, ...unary(Schema.NullOr(overviewPayloadSchema)) }),
  Rpc.make('sessions:view', { payload: scopedRequest, ...unary(sessionRows) }),
  Rpc.make('pullRequests:view', { payload: scopedRequest, ...unary(Schema.NullOr(pullRequestsPayloadSchema)) }),
  Rpc.make('spend:view', { payload: scopedRequest, ...unary(Schema.NullOr(spendPayloadSchema)) }),
  Rpc.make('models:view', { payload: scopedRequest, ...unary(Schema.NullOr(modelsPayloadSchema)) }),
  Rpc.make('compare:view', { payload: compareRequest, ...unary(Schema.NullOr(comparePayloadSchema)) }),
  Rpc.make('optimize:view', { payload: scopedRequest, ...unary(Schema.NullOr(optimizePayloadSchema)) }),
  Rpc.make('optimize:yield', { payload: scopedRequest, ...unary(Schema.NullOr(yieldPayloadSchema)) }),
  Rpc.make('skills:view', { payload: skillsRequest, ...unary(Schema.NullOr(skillsPayloadSchema)) }),
  Rpc.make('store:search', { payload: searchRequest, ...unary(searchHits) }),
  Rpc.make('export:csv', { payload: exportRequest, ...unary(exportResultSchema) }),
  Rpc.make('export:json', { payload: exportRequest, ...unary(exportResultSchema) }),
  Rpc.make('ledger-mcp:scope', { payload: scopedRequest, ...unary(ledgerMcpScopeResultSchema) }),
  Rpc.make('ledger-mcp:calls', { payload: ledgerMcpCallsRequestSchema, ...unary(ledgerMcpCallsSchema) }),
)

export const WorkerConfigRpcs = RpcGroup.make(
  Rpc.make('skills:dismiss', { payload: skillsDismissalRequestSchema, ...unary(ok) }),
  Rpc.make('models:addAlias', { payload: modelAliasSchema, ...unary(ok) }),
  Rpc.make('models:getAliases', unary(aliases)),
  Rpc.make('models:removeAlias', { payload: modelRequest, ...unary(ok) }),
  Rpc.make('models:getPriceOverrides', unary(priceOverrides)),
  Rpc.make('models:removePriceOverride', { payload: modelRequest, ...unary(ok) }),
  Rpc.make('models:setPrice', { payload: priceOverrideSchema, ...unary(ok) }),
  Rpc.make('ledger-mcp:startup:get', unary(ledgerMcpStartupModeSchema)),
  Rpc.make('ledger-mcp:startup:set', { payload: startupModeRequest, ...unary(ledgerMcpStartupModeSchema) }),
  Rpc.make('cadence:get', unary(cadenceValueSchema)),
  Rpc.make('cadence:set', { payload: cadenceRequest, ...unary(cadenceValueSchema) }),
)

export const WorkerScanRpcs = RpcGroup.make(
  Rpc.make('scan:start', { payload: scanStartRequest, ...unary(scanResult) }),
  Rpc.make('scan:active', unary(booleanValue)),
  Rpc.make('scan:abort', unary(nullValue)),
  Rpc.make('store:status', unary(scanStatusSchema)),
)

export const WorkerSettingsRpcs = RpcGroup.make(
  Rpc.make('settings:info', unary(settingsInfoSchema)),
  Rpc.make('settings:clear', unary(settingsInfoSchema)),
  Rpc.make('pricing:refresh', unary(pricingRefreshResultSchema)),
)

export const WorkerCurrencyRpcs = RpcGroup.make(
  Rpc.make('currency:get', unary(activeCurrencySchema)),
  Rpc.make('currency:set', { payload: currencyRequest, ...unary(activeCurrencySchema) }),
  Rpc.make('currency:list', unary(currencyOptionsSchema)),
)

export const WorkerRpcGroup = WorkerLifecycleRpcs.merge(
  WorkerQueryRpcs,
  WorkerConfigRpcs,
  WorkerScanRpcs,
  WorkerSettingsRpcs,
  WorkerCurrencyRpcs,
)
