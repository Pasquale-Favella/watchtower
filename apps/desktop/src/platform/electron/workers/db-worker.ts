import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

import type {
  DbWorkerCall,
  DbWorkerPayload,
  DbWorkerResult,
  DbWorkerTag,
} from '@/platform/electron/workers/rpc-operations.js'
import { DB_WORKER_TAGS } from '@/platform/electron/workers/rpc-operations.js'

/** A db-worker request failed: the worker rejected it, its generation died,
 * the supervisor refused it (capacity, shutdown) or recovery replaced it. The
 * underlying failure stays in `cause`; RPC handlers translate this error to
 * their own fixed transport error. */
export class DbWorkerRequestError extends Schema.TaggedError<DbWorkerRequestError>()('DbWorkerRequestError', {
  operation: Schema.String,
  message: Schema.Literal('The database worker request failed.'),
  cause: Schema.Defect(),
}) {
  static fromCause(operation: DbWorkerTag, cause: unknown): DbWorkerRequestError {
    return new DbWorkerRequestError({ operation, message: 'The database worker request failed.', cause })
  }
}

/** An operation without a payload (`Schema.Void`) takes no argument. */
type PayloadArgs<Tag extends DbWorkerTag> =
  undefined extends DbWorkerPayload<Tag> ? [] : [payload: DbWorkerPayload<Tag>]

/** One typed method per db-worker operation. Each call runs through the main
 * supervisor (admission, read coalescing, stale-read repeat, recovery) and
 * succeeds only after the events preceding the worker's reply were applied. */
export type DbWorkerRpc = {
  readonly [Tag in DbWorkerTag]: (
    ...payload: PayloadArgs<Tag>
  ) => Effect.Effect<DbWorkerResult<Tag>, DbWorkerRequestError>
}

/** Sends one typed call and resolves with the transport-decoded result. */
export type DbWorkerCaller = (call: DbWorkerCall) => Promise<unknown>

/** Main-process access to the db-worker (ADR 0023): typed operations of the
 * worker RPC group, owned by the supervising `DbWorkerClient`. */
export class DbWorker extends Context.Service<DbWorker, DbWorkerRpc>()('watchtower/main/DbWorker') {}

/** Build the typed facade over a caller. A caller is never interrupted
 * mid-flight: coalesced reads are shared, so one caller's interruption must
 * not cancel another's request. */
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
  // Each result was decoded by the worker group's success codec for its tag.
  return Object.fromEntries(methods) as unknown as DbWorkerRpc
}

/** Provide the typed operations of one supervising client (or a test fake). */
export const DbWorkerLive = (rpc: DbWorkerRpc): Layer.Layer<DbWorker> => Layer.succeed(DbWorker, DbWorker.of(rpc))
