import { ConfigRpcGroup } from '@watchtower/shared/rpc/config'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as RpcTest from 'effect/rpc/RpcTest'
import { describe, expect, it, vi } from 'vitest'

import { configHandlers } from '../src/platform/electron/main/rpc/handlers.js'
import { fakeDbWorker } from './db-worker-fake.js'

describe('generated config RPC contracts', () => {
  it('preserves arbitrary cadence strings, validates FX payloads, and hides worker failure detail', async () => {
    let invalidCurrency = false
    const request = vi.fn(async (tag: string, payload: unknown) => {
      if (tag === 'cadence:get') return 'custom-cadence'
      if (tag === 'cadence:set') return (payload as { value: unknown }).value
      if (tag === 'currency:get' && !invalidCurrency) return { code: 'EUR', symbol: '€', rate: 0.9 }
      throw new Error('private worker detail')
    })
    const handlers = configHandlers(Effect.succeed(0)).pipe(Layer.provide(fakeDbWorker(request)))
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(ConfigRpcGroup)
        const cadence = yield* client['cadence:get']()
        const setCadence = yield* client['cadence:set']({ value: 'manual-custom' })
        const currency = yield* client['currency:get']()
        const invalidRequest = yield* Effect.exit(client['cadence:set']({ value: 4 } as never))
        invalidCurrency = true
        const invalidResponse = yield* Effect.exit(client['currency:get']())
        return { cadence, setCadence, currency, invalidRequest, invalidResponse }
      }).pipe(Effect.scoped, Effect.provide(handlers)),
    )

    expect(result.cadence).toBe('custom-cadence')
    expect(result.setCadence).toBe('manual-custom')
    expect(result.currency).toEqual({ code: 'EUR', symbol: '€', rate: 0.9 })
    expect(Exit.isFailure(result.invalidRequest)).toBe(true)
    expect(Exit.isFailure(result.invalidResponse)).toBe(true)
    expect(JSON.stringify(result.invalidResponse)).not.toContain('private worker detail')
    expect(request.mock.calls).toEqual([
      ['cadence:get', undefined],
      ['cadence:set', { value: 'manual-custom' }],
      ['currency:get', undefined],
      ['currency:get', undefined],
    ])
  })
})
