import * as Context from 'effect/Context'
import type * as Rpc from 'effect/rpc/Rpc'
import type * as RpcGroup from 'effect/rpc/RpcGroup'
import * as RpcMiddleware from 'effect/rpc/RpcMiddleware'

/** Declares no error, so the wire contract of every method is unchanged. */
export class RpcInstrumentation extends RpcMiddleware.Service<RpcInstrumentation>()(
  'watchtower/rpc/RpcInstrumentation',
) {}

export const RpcGroupName = Context.Reference<string>('watchtower/rpc/RpcGroupName', { defaultValue: () => 'unnamed' })

/** An annotation only; it never crosses the wire. */
export const named = <R extends Rpc.Any>(name: string, group: RpcGroup.RpcGroup<R>): RpcGroup.RpcGroup<R> =>
  group.annotateRpcs(RpcGroupName, name)
