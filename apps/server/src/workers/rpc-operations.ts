import { WorkerRpcError, WorkerRpcGroup, type WorkerRpcSuccess } from '@watchtower/shared/rpc/worker'
import * as Effect from 'effect/Effect'
import type * as Rpc from 'effect/rpc/Rpc'
import type { RpcClientError } from 'effect/rpc/RpcClientError'
import type * as RpcGroup from 'effect/rpc/RpcGroup'
import * as Schema from 'effect/Schema'

import type { WorkerRpcClient } from './rpc-transport.js'

type WorkerRpcs = RpcGroup.Rpcs<typeof WorkerRpcGroup>
type WorkerRpc<Tag extends DbWorkerTag> = Extract<WorkerRpcs, { readonly _tag: Tag }>

/** The event stream and the readiness probe belong to the transport. */
export type DbWorkerTag = Exclude<WorkerRpcs['_tag'], 'worker:events' | 'worker:ready'>

export type DbWorkerPayload<Tag extends DbWorkerTag> = Rpc.Payload<WorkerRpc<Tag>>

/** Received once the transport has applied the envelope's event watermark (ADR 0037). */
export type DbWorkerResult<Tag extends DbWorkerTag> =
  Rpc.Success<WorkerRpc<Tag>> extends WorkerRpcSuccess<infer A> ? A : never

export type DbWorkerCall<Tag extends DbWorkerTag = DbWorkerTag> = {
  readonly [T in Tag]: { readonly tag: T; readonly payload: DbWorkerPayload<T> }
}[Tag]

/** A missing or extra tag is a type error. */
export type OperationHandlers<Group extends RpcGroup.Any, E = unknown, R = never> = {
  readonly [Tag in Extract<RpcGroup.Rpcs<Group>['_tag'], DbWorkerTag>]: (
    payload: DbWorkerPayload<Tag>,
  ) => Effect.Effect<unknown, E, R>
}

export const DB_WORKER_TAGS: ReadonlyArray<DbWorkerTag> = Array.from(WorkerRpcGroup.requests.keys()).filter(
  (tag): tag is DbWorkerTag => tag !== 'worker:events' && tag !== 'worker:ready',
)

/**
 * Only pure reads: coalescing anything else would drop its write or broadcast. `scan:active` is
 * left out on purpose, because an answer computed before a scan started could reach a window that
 * boots later.
 */
export const DEDUPABLE_READS: ReadonlySet<DbWorkerTag> = new Set<DbWorkerTag>([
  'cadence:get',
  'store:status',
  'store:views',
  'store:projects',
  'store:sessions',
  'store:session',
  'store:analytics',
  'store:search',
  'overview:query',
  'sessions:view',
  'pullRequests:view',
  'spend:view',
  'models:view',
  'compare:view',
  'optimize:view',
  'optimize:yield',
  'skills:view',
  'models:getAliases',
  'models:getPriceOverrides',
  'settings:info',
  'ledger-mcp:scope',
  'ledger-mcp:calls',
  'ledger-mcp:startup:get',
  'currency:get',
  'currency:list',
])

/** Null for a call that must always execute. */
export function readFlightKey(call: DbWorkerCall): string | null {
  if (!DEDUPABLE_READS.has(call.tag)) return null
  return `${call.tag}\n${JSON.stringify(call.payload) ?? ''}`
}

type LegacyOperation = {
  readonly tag: DbWorkerTag
  readonly payload: (args: ReadonlyArray<unknown>) => unknown
}

const noPayload = () => undefined
const scope = (args: ReadonlyArray<unknown>) => ({ scope: args[0] })
const model = (args: ReadonlyArray<unknown>) => ({ model: args[0] })

/** For the test facade of the worker context only. */
const legacyOperations: Readonly<Record<string, LegacyOperation>> = {
  'store:views': { tag: 'store:views', payload: noPayload },
  'store:projects': { tag: 'store:projects', payload: noPayload },
  'store:sessions': { tag: 'store:sessions', payload: args => ({ filter: args[0] }) },
  'store:session': {
    tag: 'store:session',
    payload: args => ({ sessionId: args[0], ...(args[1] === undefined ? {} : { sourceId: args[1] }) }),
  },
  'store:analytics': { tag: 'store:analytics', payload: noPayload },
  'overview:query': { tag: 'overview:query', payload: scope },
  'sessions:view': { tag: 'sessions:view', payload: scope },
  'pullRequests:view': { tag: 'pullRequests:view', payload: scope },
  'spend:view': { tag: 'spend:view', payload: scope },
  'models:view': { tag: 'models:view', payload: scope },
  'compare:view': { tag: 'compare:view', payload: args => ({ scope: args[0], pair: args[1], projectKey: args[2] }) },
  'optimize:view': { tag: 'optimize:view', payload: scope },
  'optimize:yield': { tag: 'optimize:yield', payload: scope },
  'skills:view': { tag: 'skills:view', payload: args => ({ scope: args[0], thresholds: args[1] }) },
  'store:search': { tag: 'store:search', payload: args => ({ query: args[0] }) },
  'export:csv': { tag: 'export:csv', payload: args => ({ outputPath: args[0] }) },
  'export:json': { tag: 'export:json', payload: args => ({ outputPath: args[0] }) },
  'skills:dismiss': { tag: 'skills:dismiss', payload: args => args[0] },
  'models:addAlias': { tag: 'models:addAlias', payload: args => ({ model: args[0], aliasOf: args[1] }) },
  'models:getAliases': { tag: 'models:getAliases', payload: noPayload },
  'models:removeAlias': { tag: 'models:removeAlias', payload: model },
  'models:getPriceOverrides': { tag: 'models:getPriceOverrides', payload: noPayload },
  'models:removePriceOverride': { tag: 'models:removePriceOverride', payload: model },
  'models:setPrice': {
    tag: 'models:setPrice',
    payload: args => ({ model: args[0], inputPricePerMillion: args[1], outputPricePerMillion: args[2] }),
  },
  'ledger-mcp:startup:get': { tag: 'ledger-mcp:startup:get', payload: noPayload },
  'ledger-mcp:startup:set': { tag: 'ledger-mcp:startup:set', payload: args => ({ mode: args[0] }) },
  'ledger-mcp:scope': { tag: 'ledger-mcp:scope', payload: scope },
  'ledger-mcp:calls': { tag: 'ledger-mcp:calls', payload: args => args[0] },
  'scan:start': { tag: 'scan:start', payload: args => args[0] ?? {} },
  'scan:active': { tag: 'scan:active', payload: noPayload },
  'scan:abort': { tag: 'scan:abort', payload: noPayload },
  shutdown: { tag: 'worker:shutdown', payload: noPayload },
  'cadence:get': { tag: 'cadence:get', payload: noPayload },
  'cadence:set': { tag: 'cadence:set', payload: args => ({ value: args[0] }) },
  'store:status': { tag: 'store:status', payload: noPayload },
  'settings:info': { tag: 'settings:info', payload: noPayload },
  'settings:clear': { tag: 'settings:clear', payload: noPayload },
  'pricing:refresh': { tag: 'pricing:refresh', payload: noPayload },
  'currency:get': { tag: 'currency:get', payload: noPayload },
  'currency:set': { tag: 'currency:set', payload: args => ({ code: args[0] }) },
  'currency:list': { tag: 'currency:list', payload: noPayload },
}

/** The payload is not decoded; undefined for an unknown operation. */
export function legacyWorkerPayload(
  operation: string,
  args: ReadonlyArray<unknown>,
): { readonly tag: DbWorkerTag; readonly payload: unknown } | undefined {
  const entry = Object.hasOwn(legacyOperations, operation) ? legacyOperations[operation] : undefined
  return entry && { tag: entry.tag, payload: entry.payload(args) }
}

export function sendWorkerCall(
  client: WorkerRpcClient,
  call: DbWorkerCall,
): Effect.Effect<unknown, WorkerRpcError | RpcClientError> {
  // TypeScript cannot correlate the tag and the payload of the call union.
  const method = client[call.tag] as (payload: unknown) => Effect.Effect<unknown, WorkerRpcError | RpcClientError>
  return Effect.suspend(() => method(call.payload))
}
