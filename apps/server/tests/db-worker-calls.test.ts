import { WorkerRpcError } from '@watchtower/shared/rpc/worker'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'

import { DbWorker, DbWorkerRequestError, makeDbWorkerRpc } from '../src/workers/db-worker.js'
import {
  DB_WORKER_TAGS,
  type DbWorkerCall,
  type DbWorkerTag,
  DEDUPABLE_READS,
  readFlightKey,
} from '../src/workers/rpc-operations.js'
import { fakeDbWorker } from './db-worker-fake.js'
import { makeControlledDbWorker, overviewCall } from './db-worker-transport-helper.js'

/** A new operation fails here until it is classified. */
const CLASSIFICATION: Readonly<Record<DbWorkerTag, 'shared-read' | 'always-runs'>> = {
  'cadence:get': 'shared-read',
  'store:status': 'shared-read',
  'store:views': 'shared-read',
  'store:projects': 'shared-read',
  'store:sessions': 'shared-read',
  'store:session': 'shared-read',
  'store:analytics': 'shared-read',
  'store:search': 'shared-read',
  'overview:query': 'shared-read',
  'sessions:view': 'shared-read',
  'pullRequests:view': 'shared-read',
  'spend:view': 'shared-read',
  'models:view': 'shared-read',
  'compare:view': 'shared-read',
  'optimize:view': 'shared-read',
  'optimize:yield': 'shared-read',
  'skills:view': 'shared-read',
  'models:getAliases': 'shared-read',
  'models:getPriceOverrides': 'shared-read',
  'settings:info': 'shared-read',
  'ledger-mcp:scope': 'shared-read',
  'ledger-mcp:calls': 'shared-read',
  'ledger-mcp:startup:get': 'shared-read',
  'currency:get': 'shared-read',
  'currency:list': 'shared-read',
  'export:csv': 'always-runs',
  'export:json': 'always-runs',
  'skills:dismiss': 'always-runs',
  'models:addAlias': 'always-runs',
  'models:removeAlias': 'always-runs',
  'models:setPrice': 'always-runs',
  'models:removePriceOverride': 'always-runs',
  'ledger-mcp:startup:set': 'always-runs',
  'cadence:set': 'always-runs',
  'currency:set': 'always-runs',
  'scan:start': 'always-runs',
  'scan:active': 'always-runs',
  'scan:abort': 'always-runs',
  'settings:clear': 'always-runs',
  'pricing:refresh': 'always-runs',
  'worker:shutdown': 'always-runs',
}

describe('typed db-worker calls', () => {
  it('lists every unary worker operation and never the transport-owned ones', () => {
    expect(DB_WORKER_TAGS).toContain('store:views')
    expect(DB_WORKER_TAGS).toContain('worker:shutdown')
    expect(DB_WORKER_TAGS).not.toContain('worker:events')
    expect(DB_WORKER_TAGS).not.toContain('worker:ready')
  })

  it('classifies every operation as a shared read or one that always runs', () => {
    expect([...DB_WORKER_TAGS].sort()).toEqual(Object.keys(CLASSIFICATION).sort())
    for (const tag of DB_WORKER_TAGS)
      expect([tag, DEDUPABLE_READS.has(tag)]).toEqual([tag, CLASSIFICATION[tag] === 'shared-read'])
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

  it.effect('sends a cancellable typed read and refuses a write before it reaches the worker', () =>
    Effect.gen(function* () {
      const { client, transport } = yield* echoClient
      const signal = new AbortController().signal
      const result = yield* Effect.promise(() => client.callRead(overviewCall('week'), signal))
      expect(result).toEqual(overviewCall('week'))
      const refused = yield* Effect.promise(() =>
        client.callRead({ tag: 'models:removeAlias', payload: { model: 'raw' } }, signal).then(
          () => null,
          (error: unknown) => error,
        ),
      )
      expect(refused).toMatchObject({ message: 'operation is not a database worker read' })
      expect(transport.calls.map(call => call.tag)).toEqual(['overview:query'])
    }),
  )
})
