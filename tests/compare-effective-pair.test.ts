import * as Effect from 'effect/Effect'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createCompareAtoms, createCompareQuery, pairToSelect } from '../src/renderer/features/compare/compare-atoms.js'
import { periodAtom } from '../src/renderer/platform/atoms/scope-atoms.js'
import type { ComparePair, ComparePayload } from '../src/shared/schemas/compare.js'
import type { OverviewScope } from '../src/shared/schemas/overview.js'
import { makeAnalyticsRpcTestClient } from './analytics-rpc-test-helper.js'

const model = (name: string) => ({
  model: name,
  displayName: name,
  calls: 1,
  costUSD: 2,
  outputTokens: 3,
  inputTokens: 4,
  cacheReadTokens: 5,
  totalTurns: 6,
  editTurns: 7,
  oneShotTurns: 8,
  retries: 9,
})

const payload = (...names: string[]): ComparePayload => {
  const [a = 'a', b = 'b'] = names
  return {
    models: names.map(model),
    report: { modelA: model(a), modelB: model(b), metrics: [], categories: [], workingStyle: [] },
  }
}

const registries: AtomRegistry.AtomRegistry[] = []
function setup(compare: (scope: OverviewScope, pair?: ComparePair) => Promise<ComparePayload | null>) {
  const registry = AtomRegistry.make()
  registries.push(registry)
  const client = makeAnalyticsRpcTestClient(Atom.context(), { compare })
  const query = createCompareQuery(client.runtime, (scope, pair) =>
    Effect.flatMap(client, service => service('compare:view', pair === undefined ? { scope } : { scope, pair })),
  )
  const atoms = createCompareAtoms(query)
  // What useCompareStore does: mount the request, hand it to the slot, pin the slot.
  registry.mount(atoms.compareRequestAtom)
  const select = () => registry.set(atoms.compareQuery.requestAtom, registry.get(atoms.compareRequestAtom))
  atoms.compareQuery.pin(registry)
  select()
  return { registry, select, ...atoms }
}

afterEach(() => {
  for (const registry of registries.splice(0)) registry.dispose()
})

describe('pairToSelect', () => {
  it('keeps a pair whose models are loaded and replaces one that is not', () => {
    const models = [model('a'), model('b'), model('c')]
    expect(pairToSelect(models, { modelA: 'c', modelB: 'a' })).toBeNull()
    expect(pairToSelect(models, { modelA: 'gone', modelB: 'a' })).toEqual({ modelA: 'a', modelB: 'a' })
    expect(pairToSelect(undefined, { modelA: 'x', modelB: 'y' })).toBeNull()
  })
})

describe('compare request atom', () => {
  it('does not re-request when the payload only reports the server-selected pair', async () => {
    const compare = vi.fn(async () => payload('a', 'b'))
    const { registry, compareQuery, compareRequestAtom } = setup(compare)
    await vi.waitFor(() => expect(registry.get(compareQuery.resultAtom)._tag).toBe('Success'))
    expect(registry.get(compareRequestAtom).pair).toBeUndefined()
    expect(compare).toHaveBeenCalledTimes(1)
  })

  it('corrects a picked pair that the loaded models do not offer, without writing it back', async () => {
    const compare = vi.fn(async () => payload('a', 'b', 'c'))
    const { registry, select, compareQuery, compareRequestAtom, compareSelectionAtom } = setup(compare)
    registry.set(compareSelectionAtom, { modelA: 'gone', modelB: 'c' })
    select()
    await vi.waitFor(() => expect(registry.get(compareQuery.resultAtom)._tag).toBe('Success'))
    expect(registry.get(compareRequestAtom).pair).toEqual({ modelA: 'a', modelB: 'c' })
    expect(registry.get(compareSelectionAtom)).toEqual({ modelA: 'gone', modelB: 'c' })
  })

  it('seeds a scope change with the pair that was showing', async () => {
    const compare = vi.fn(async () => payload('b', 'a'))
    const { registry, select, compareQuery, compareRequestAtom } = setup(compare)
    await vi.waitFor(() => expect(registry.get(compareQuery.resultAtom)._tag).toBe('Success'))
    registry.set(periodAtom, 'week')
    select()
    expect(registry.get(compareRequestAtom)).toEqual({
      scope: { period: 'week' },
      pair: { modelA: 'b', modelB: 'a' },
    })
    registry.set(periodAtom, 'today')
  })
})
