import * as Context from 'effect/Context'
import type * as Rpc from 'effect/rpc/Rpc'
import type * as RpcGroup from 'effect/rpc/RpcGroup'
import * as RpcMiddleware from 'effect/rpc/RpcMiddleware'

/**
 * Per-request instrumentation of the renderer-facing RPC servers: a span per method, request and latency metrics, and
 * a defect log. Only the main process implements it; clients do not need it (`requiredForClient` is false), and it
 * declares no error, so the wire contract of every method is unchanged. Error mapping stays in each handler's RPC
 * boundary (ADR 0037).
 */
export class RpcInstrumentation extends RpcMiddleware.Service<RpcInstrumentation>()(
  'watchtower/rpc/RpcInstrumentation',
) {}

/** The group a method was declared in, read by {@link RpcInstrumentation} to name its span and metric series. */
export const RpcGroupName = Context.Reference<string>('watchtower/rpc/RpcGroupName', { defaultValue: () => 'unnamed' })

/** Names every method of a group for instrumentation. The name is an annotation only: it never crosses the wire. */
export const named = <R extends Rpc.Any>(name: string, group: RpcGroup.RpcGroup<R>): RpcGroup.RpcGroup<R> =>
  group.annotateRpcs(RpcGroupName, name)
