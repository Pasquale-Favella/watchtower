import * as Effect from 'effect/Effect'
import type * as Rpc from 'effect/rpc/Rpc'
import type { RpcClientError } from 'effect/rpc/RpcClientError'
import type * as RpcGroup from 'effect/rpc/RpcGroup'
import * as Schema from 'effect/Schema'

import { WorkerRpcError, WorkerRpcGroup, type WorkerRpcSuccess } from '@/shared/rpc/worker.js'
import type { WorkerRpcClient } from '@/platform/electron/workers/rpc-transport.js'

type WorkerRpcs = RpcGroup.Rpcs<typeof WorkerRpcGroup>
type WorkerRpc<Tag extends DbWorkerTag> = Extract<WorkerRpcs, { readonly _tag: Tag }>

/** The unary db-worker operations a main-process caller may invoke. The event
 * stream and the readiness probe belong to the transport itself. */
export type DbWorkerTag = Exclude<WorkerRpcs['_tag'], 'worker:events' | 'worker:ready'>

/** The decoded payload of one db-worker operation. */
export type DbWorkerPayload<Tag extends DbWorkerTag> = Rpc.Payload<WorkerRpc<Tag>>

/** The value a caller receives once the transport has applied the success
 * envelope's event watermark (ADR 0037). */
export type DbWorkerResult<Tag extends DbWorkerTag> =
  Rpc.Success<WorkerRpc<Tag>> extends WorkerRpcSuccess<infer A> ? A : never

/** One typed db-worker request: the operation tag and its decoded payload. */
export type DbWorkerCall<Tag extends DbWorkerTag = DbWorkerTag> = {
  readonly [T in Tag]: { readonly tag: T; readonly payload: DbWorkerPayload<T> }
}[Tag]

/** Every unary operation tag of the worker group, in declaration order. */
export const DB_WORKER_TAGS: ReadonlyArray<DbWorkerTag> = Array.from(WorkerRpcGroup.requests.keys()).filter(
  (tag): tag is DbWorkerTag => tag !== 'worker:events' && tag !== 'worker:ready',
)

/** Pure reads: safe to coalesce when the same tag and payload is already in
 * flight (double-mounts, tick+mount races). `scan:active` is deliberately NOT
 * here: it is a time-varying flag, and a coalesced answer computed before a
 * scan started could be served to a window booting a tick later. Everything
 * else (scans, writes, config changes, exports, clears) always executes:
 * dropping one would drop its broadcast or its write. */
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

/** The in-flight identity of a coalescible read: its tag and the JSON form of
 * its decoded payload. Returns null for a call that must always execute. */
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

/** Positional compatibility for the remaining string callers (the ledger MCP
 * query adapter). Typed callers build a {@link DbWorkerCall} directly. */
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
  'compare:view': { tag: 'compare:view', payload: args => ({ scope: args[0], pair: args[1] }) },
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

const invalidRequest = (): WorkerRpcError =>
  new WorkerRpcError({ code: 'invalid-request', message: 'The database worker operation failed.' })

/** Map one positional string request onto its tag and an undecoded payload,
 * or undefined for an unknown operation. */
export function legacyWorkerPayload(
  operation: string,
  args: ReadonlyArray<unknown>,
): { readonly tag: DbWorkerTag; readonly payload: unknown } | undefined {
  const entry = Object.hasOwn(legacyOperations, operation) ? legacyOperations[operation] : undefined
  return entry && { tag: entry.tag, payload: entry.payload(args) }
}

/** Translate one positional string request into a decoded typed call. An
 * unknown operation or a payload its schema rejects fails as `invalid-request`
 * before anything reaches the worker. */
export function legacyWorkerCall(operation: string, args: ReadonlyArray<unknown>): DbWorkerCall | WorkerRpcError {
  const raw = legacyWorkerPayload(operation, args)
  const rpc = raw && WorkerRpcGroup.requests.get(raw.tag)
  if (!raw || !rpc) return invalidRequest()
  const decoded = Schema.decodeUnknownResult(rpc.payloadSchema)(raw.payload)
  if (decoded._tag === 'Failure') return invalidRequest()
  // The payload was decoded by the codec registered under this very tag.
  return { tag: raw.tag, payload: decoded.success } as DbWorkerCall
}

/** Dispatch one typed call to the generated client of a worker generation. */
export function sendWorkerCall(
  client: WorkerRpcClient,
  call: DbWorkerCall,
): Effect.Effect<unknown, WorkerRpcError | RpcClientError> {
  // The tag selects both the payload type and its generated client method.
  // TypeScript cannot correlate the two members of the closed call union.
  const method = client[call.tag] as (payload: unknown) => Effect.Effect<unknown, WorkerRpcError | RpcClientError>
  return Effect.suspend(() => method(call.payload))
}
