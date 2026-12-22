import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

import type { DbWorkerCall, DbWorkerPayload, DbWorkerResult, DbWorkerTag } from './rpc-operations.js'
import { DB_WORKER_TAGS } from './rpc-operations.js'

/** The failure stays in `cause`; RPC handlers translate this into their own fixed error. */
export class DbWorkerRequestError extends Schema.TaggedError<DbWorkerRequestError>()('DbWorkerRequestError', {
  operation: Schema.String,
  message: Schema.Literal('The database worker request failed.'),
  cause: Schema.Defect(),
}) {
  static fromCause(operation: DbWorkerTag, cause: unknown): DbWorkerRequestError {
    return new DbWorkerRequestError({ operation, message: 'The database worker request failed.', cause })
  }
}

/** An operation without a payload takes no argument. */
type PayloadArgs<Tag extends DbWorkerTag> =
  undefined extends DbWorkerPayload<Tag> ? [] : [payload: DbWorkerPayload<Tag>]

/** Succeeds only after the events preceding the worker's reply were applied. */
export type DbWorkerRpc = {
  readonly [Tag in DbWorkerTag]: (
    ...payload: PayloadArgs<Tag>
  ) => Effect.Effect<DbWorkerResult<Tag>, DbWorkerRequestError>
}

export type DbWorkerCaller = (call: DbWorkerCall) => Promise<unknown>

export class DbWorker extends Context.Service<DbWorker, DbWorkerRpc>()('watchtower/main/DbWorker') {}

/**
 * The caller is never interrupted: coalesced reads are shared, so one interruption must not cancel
 * another's request.
 */
export function makeDbWorkerRpc(caller: DbWorkerCaller): DbWorkerRpc {
  const methods = DB_WORKER_TAGS.map(tag => {
    const method = (payload?: unknown) =>
      Effect.tryPromise({
        // The tag and payload come from the same generated method signature.
        try: () => caller({ tag, payload } as DbWorkerCall),
        catch: cause => DbWorkerRequestError.fromCause(tag, cause),
      })
    return [tag, method] as const
  })
  // Each result was decoded by the success codec of its tag.
  return Object.fromEntries(methods) as unknown as DbWorkerRpc
}

export const DbWorkerLive = (rpc: DbWorkerRpc): Layer.Layer<DbWorker> => Layer.succeed(DbWorker, DbWorker.of(rpc))
