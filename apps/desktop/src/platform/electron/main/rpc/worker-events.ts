import { activeCurrencySchema } from '@watchtower/shared/schemas/fx'
import { storeChangedMessageSchema } from '@watchtower/shared/schemas/ipc'
import { scanProgressSchema } from '@watchtower/shared/schemas/scan'
import * as Result from 'effect/Result'
import * as Schema from 'effect/Schema'

import type { LifecyclePublishEvent } from '@/platform/electron/main/rpc/lifecycle.js'
import type { DbWorkerEvent } from '@/platform/electron/workers/protocol.js'

const invalidPayloadEventSchema = Schema.Literals(['scan:progress', 'store:changed', 'currency:changed', 'scan:error'])

export class WorkerLifecycleEventError extends Schema.TaggedError<WorkerLifecycleEventError>()(
  'WorkerLifecycleEventError',
  {
    code: Schema.Literal('invalid-payload'),
    event: invalidPayloadEventSchema,
  },
) {}

type LifecycleWorkerEventName = Schema.Schema.Type<typeof invalidPayloadEventSchema>

function decodePayload<S extends Schema.ConstraintDecoder<unknown>, A>(
  event: LifecycleWorkerEventName,
  schema: S,
  payload: unknown,
  map: (value: S['Type']) => A,
): Result.Result<A, WorkerLifecycleEventError> {
  const decoded = Schema.decodeUnknownResult(schema)(payload)
  if (Result.isFailure(decoded)) {
    return Result.fail(new WorkerLifecycleEventError({ code: 'invalid-payload', event }))
  }
  return Result.succeed(map(decoded.success))
}

/** Maps internal worker broadcasts to renderer-safe lifecycle inputs. */
export function lifecycleEventFromWorker(
  input: DbWorkerEvent,
): Result.Result<LifecyclePublishEvent | undefined, WorkerLifecycleEventError> {
  switch (input.event) {
    case 'scan:progress':
      return decodePayload('scan:progress', scanProgressSchema, input.progress, progress => ({
        _tag: 'ScanProgress',
        progress,
      }))
    case 'scan:error':
      return decodePayload('scan:error', Schema.String, input.message, message => ({ _tag: 'ScanError', message }))
    case 'scan:idle':
      return Result.succeed({ _tag: 'ScanIdle' })
    case 'store:changed':
      return decodePayload('store:changed', storeChangedMessageSchema, input.metadata, metadata => ({
        _tag: 'StoreChanged',
        metadata,
      }))
    case 'ledger:reset':
      return Result.succeed({ _tag: 'LedgerReset' })
    case 'config:changed':
      return Result.succeed({ _tag: 'ConfigChanged' })
    case 'currency:changed':
      return decodePayload('currency:changed', activeCurrencySchema, input.currency, currency => ({
        _tag: 'CurrencyChanged',
        currency,
      }))
    case 'oplog':
      return Result.succeed(undefined)
  }
}
