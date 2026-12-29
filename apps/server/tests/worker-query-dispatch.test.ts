import { openLedgerFixture } from '@watchtower/infrastructure/testing/fixtures/ledger-runtime'
import * as Effect from 'effect/Effect'
import { describe, expect, it } from 'vitest'

import { isLedgerQueryCall, ledgerQueryRequest, type LedgerQueryTag } from '../src/workers/query-dispatch.js'
import type { DbWorkerCall } from '../src/workers/rpc-operations.js'

const scope = { period: 'lifetime' } as const
const calls: Array<DbWorkerCall<LedgerQueryTag>> = [
  { tag: 'store:views', payload: undefined },
  { tag: 'store:projects', payload: undefined },
  { tag: 'store:sessions', payload: {} },
  { tag: 'sessions:view', payload: { scope } },
  { tag: 'pullRequests:view', payload: { scope } },
  { tag: 'spend:view', payload: { scope } },
  { tag: 'models:view', payload: { scope } },
  { tag: 'compare:view', payload: { scope } },
  { tag: 'compare:view', payload: { scope, projectKey: '/a/src' } },
  { tag: 'optimize:view', payload: { scope } },
  { tag: 'skills:view', payload: { scope } },
  { tag: 'optimize:yield', payload: { scope } },
  { tag: 'store:session', payload: { sessionId: 'missing-session' } },
  { tag: 'store:analytics', payload: undefined },
  { tag: 'overview:query', payload: { scope } },
  { tag: 'store:search', payload: { query: '' } },
]
const requests = calls.map((call): [LedgerQueryTag, DbWorkerCall<LedgerQueryTag>] => [call.tag, call])

describe('worker query transport', () => {
  it.each(requests)('runs %s in the existing native worker runtime', async (tag, call) => {
    const fixture = openLedgerFixture()
    const query = ledgerQueryRequest(call)
    expect(Effect.isEffect(query)).toBe(true)
    const result = await fixture.runtime.runPromise(query)
    if (tag === 'store:session') expect(result).toBeNull()
    else expect(result).toBeDefined()
  })

  it.each(['export:csv', 'export:json'] as const)('%s avoids file access for an empty ledger', async tag => {
    const fixture = openLedgerFixture()
    const query = ledgerQueryRequest({ tag, payload: { outputPath: 'unused-destination' } })
    expect(await fixture.runtime.runPromise(query)).toEqual({
      ok: false,
      error: 'no data to export yet — scan first',
    })
  })

  it.each([
    { tag: 'scan:start', payload: {} },
    { tag: 'scan:abort', payload: undefined },
    { tag: 'settings:clear', payload: undefined },
  ] satisfies DbWorkerCall[])('leaves $tag with the supervisor', call => {
    expect(isLedgerQueryCall(call)).toBe(false)
  })
})
