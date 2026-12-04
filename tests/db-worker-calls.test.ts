import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'

import { DbWorker, DbWorkerRequestError, makeDbWorkerRpc } from '../src/platform/electron/workers/db-worker.js'
import {
  DB_WORKER_TAGS,
  type DbWorkerCall,
  legacyWorkerCall,
  readFlightKey,
} from '../src/platform/electron/workers/rpc-operations.js'
import { WorkerRpcError } from '../src/shared/rpc/worker.js'
import { fakeDbWorker } from './db-worker-fake.js'
import { makeControlledDbWorker, overviewCall } from './db-worker-transport-helper.js'
import { describe, expect, it } from './support/effect.js'

describe('typed db-worker calls', () => {
  it('lists every unary worker operation and never the transport-owned ones', () => {
    expect(DB_WORKER_TAGS).toContain('store:views')
    expect(DB_WORKER_TAGS).toContain('worker:shutdown')
    expect(DB_WORKER_TAGS).not.toContain('worker:events')
    expect(DB_WORKER_TAGS).not.toContain('worker:ready')
  })

  it('translates positional legacy requests into decoded typed calls', () => {
    expect(legacyWorkerCall('store:session', ['session-1', 42])).toEqual({
      tag: 'store:session',
      payload: { sessionId: 'session-1', sourceId: 42 },
    })
    expect(legacyWorkerCall('models:setPrice', ['model', 1, 2])).toEqual({
      tag: 'models:setPrice',
      payload: { model: 'model', inputPricePerMillion: 1, outputPricePerMillion: 2 },
    })
    expect(legacyWorkerCall('shutdown', [])).toEqual({ tag: 'worker:shutdown', payload: undefined })
    expect(legacyWorkerCall('scan:start', [])).toEqual({ tag: 'scan:start', payload: {} })
  })

  it('refuses an unknown operation or a payload its schema rejects as invalid-request', () => {
    for (const call of [
      legacyWorkerCall('unknown:op', []),
      legacyWorkerCall('toString', []),
      legacyWorkerCall('overview:query', [{ period: 'forever' }]),
    ]) {
      expect(call).toBeInstanceOf(WorkerRpcError)
      expect(call).toMatchObject({ code: 'invalid-request' })
    }
  })

  it('keys a coalescible read by its tag and payload, and never a write', () => {
    expect(readFlightKey(overviewCall('today'))).toBe(readFlightKey(overviewCall('today')))
    expect(readFlightKey(overviewCall('today'))).not.toBe(readFlightKey(overviewCall('week')))
    expect(readFlightKey({ tag: 'scan:active', payload: undefined })).toBeNull()
    expect(readFlightKey({ tag: 'models:removeAlias', payload: { model: 'raw' } })).toBeNull()
  })

  it.effect('runs each typed method as one call and wraps a failure with its operation', () =>
    Effect.gen(function* () {
      const calls: DbWorkerCall[] = []
      const rpc = makeDbWorkerRpc(async call => {
        calls.push(call)
        if (call.tag === 'currency:set') throw new Error('private worker detail')
        return call.tag === 'scan:active' ? true : { ok: true }
      })
      expect(yield* rpc['scan:active']()).toBe(true)
      expect(yield* rpc['models:removeAlias']({ model: 'raw' })).toEqual({ ok: true })
      const failure = yield* Effect.exit(rpc['currency:set']({ code: 'EUR' }))
      expect(calls).toEqual([
        { tag: 'scan:active', payload: undefined },
        { tag: 'models:removeAlias', payload: { model: 'raw' } },
        { tag: 'currency:set', payload: { code: 'EUR' } },
      ])
      expect(Exit.isFailure(failure)).toBe(true)
      const error = yield* Effect.flip(rpc['currency:set']({ code: 'EUR' }))
      expect(error).toBeInstanceOf(DbWorkerRequestError)
      expect(error).toMatchObject({ operation: 'currency:set', message: 'The database worker request failed.' })
    }),
  )

  it.effect('provides the typed operations as the DbWorker service', () =>
    Effect.gen(function* () {
      const worker = yield* DbWorker
      expect(yield* worker['cadence:get']()).toBe('daily')
    }).pipe(Effect.provide(fakeDbWorker(async tag => (tag === 'cadence:get' ? 'daily' : null)))),
  )
})

/** A started client whose transport echoes each typed call back; terminated with the test scope. */
const echoClient = Effect.acquireRelease(
  Effect.gen(function* () {
    const controlled = makeControlledDbWorker((transport, call, index) =>
      transport.resolveCall(index, { tag: call.tag, payload: call.payload }),
    )
    const [transport] = controlled.transports
    if (!transport) return yield* Effect.die(new Error('the client opened no transport'))
    transport.resolveReady()
    yield* Effect.promise(() => controlled.client.ready)
    return { client: controlled.client, transport }
  }),
  ({ client }) => Effect.promise(() => client.terminate()),
)

describe('DbWorkerClient typed entry points', () => {
  it.effect('sends typed calls, coalescing identical reads by payload', () =>
    Effect.gen(function* () {
      const { client, transport } = yield* echoClient
      const [first, second] = yield* Effect.all(
        [client.rpc['store:session']({ sessionId: 's-1' }), client.rpc['store:session']({ sessionId: 's-1' })],
        { concurrency: 'unbounded' },
      )
      expect(first).toEqual(second)
      expect(transport.calls.map(({ tag, payload }) => ({ tag, payload }))).toEqual([
        { tag: 'store:session', payload: { sessionId: 's-1' } },
      ])
    }),
  )

  it.effect('translates a legacy request before supervision and refuses an invalid one locally', () =>
    Effect.gen(function* () {
      const { client, transport } = yield* echoClient
      const result = yield* Effect.promise(() => client.request('models:addAlias', 'raw', 'known'))
      expect(result).toEqual({ tag: 'models:addAlias', payload: { model: 'raw', aliasOf: 'known' } })
      const refused = yield* Effect.promise(() =>
        client.request('not:an-op').then(
          () => null,
          error => error,
        ),
      )
      expect(refused).toMatchObject({ _tag: 'WorkerRpcError', code: 'invalid-request' })
      expect(transport.calls).toHaveLength(1)
    }),
  )
})
