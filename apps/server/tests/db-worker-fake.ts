import { WorkerRpcGroup } from '@watchtower/shared/rpc/worker'
import type * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

import { type DbWorker, DbWorkerLive, makeDbWorkerRpc } from '../src/workers/db-worker.js'
import type { DbWorkerTag } from '../src/workers/rpc-operations.js'

export type FakeDbWorkerRequest = (tag: DbWorkerTag, payload: unknown) => Promise<unknown>

/** Decodes with the worker group's success codec, as the real transport does. */
async function decodeAnswer(tag: DbWorkerTag, answer: Promise<unknown>): Promise<unknown> {
  const rpc = WorkerRpcGroup.requests.get(tag)
  if (!rpc) throw new Error(`Unknown worker operation: ${tag}`)
  const decoded = Schema.decodeUnknownResult(rpc.successSchema)({ value: await answer, eventSequence: 0 })
  if (decoded._tag === 'Failure') throw new Error(`Schema-invalid worker answer for ${tag}`)
  return (decoded.success as { readonly value: unknown }).value
}

export function fakeDbWorker(request: FakeDbWorkerRequest): Layer.Layer<DbWorker> {
  return DbWorkerLive(makeDbWorkerRpc(call => decodeAnswer(call.tag, request(call.tag, call.payload))))
}
