import { WorkerRpcGroup } from '@watchtower/shared/rpc/worker'
import type * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

import { type DbWorker, DbWorkerLive, makeDbWorkerRpc } from '../src/platform/electron/workers/db-worker.js'
import type { DbWorkerTag } from '../src/platform/electron/workers/rpc-operations.js'

/** A fake worker answering each typed call by its tag and decoded payload
 * (`undefined` for an operation without one). */
export type FakeDbWorkerRequest = (tag: DbWorkerTag, payload: unknown) => Promise<unknown>

/** Decode a fake answer with the worker group's success codec, as the real
 * transport does: a value the schema refuses fails the call, never reaching
 * a handler. */
async function decodeAnswer(tag: DbWorkerTag, answer: Promise<unknown>): Promise<unknown> {
  const rpc = WorkerRpcGroup.requests.get(tag)
  if (!rpc) throw new Error(`Unknown worker operation: ${tag}`)
  const decoded = Schema.decodeUnknownResult(rpc.successSchema)({ value: await answer, eventSequence: 0 })
  if (decoded._tag === 'Failure') throw new Error(`Schema-invalid worker answer for ${tag}`)
  return (decoded.success as { readonly value: unknown }).value
}

/** Provide `DbWorker` from a fake request function, for handler and capability tests. */
export function fakeDbWorker(request: FakeDbWorkerRequest): Layer.Layer<DbWorker> {
  return DbWorkerLive(makeDbWorkerRpc(call => decodeAnswer(call.tag, request(call.tag, call.payload))))
}
