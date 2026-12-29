import type { ComparePair, ComparePayload } from '@watchtower/shared/schemas/compare'
import type { OverviewScope } from '@watchtower/shared/schemas/overview'
import * as Effect from 'effect/Effect'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createCompareAtoms, createCompareQuery, pairToSelect } from '../src/renderer/features/compare/compare-atoms.js'
import { periodAtom } from '../src/renderer/platform/atoms/scope-atoms.js'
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

const project = { key: '/a/src', name: 'src', path: '/a/src' }

const payload = (...names: string[]): ComparePayload => {
  const [a = 'a', b = 'b'] = names
  return {
    models: names.map(model),
    report: { modelA: model(a), modelB: model(b), metrics: [], categories: [], workingStyle: [] },
    projects: [],
  }
}

const registries: AtomRegistry.AtomRegistry[] = []
function setup(
  compare: (scope: OverviewScope, pair?: ComparePair, projectKey?: string) => Promise<ComparePayload | null>,
) {
  const registry = AtomRegistry.make()
  registries.push(registry)
  const client = makeAnalyticsRpcTestClient(Atom.context(), { compare })
  const query = createCompareQuery(client.runtime, request =>
    Effect.flatMap(client, service => service('compare:view', request)),
  )
  const atoms = createCompareAtoms(query)
  // Mirrors what useCompareStore does.
  registry.mount(atoms.compareRequestAtom)
  const select = () => registry.set(atoms.compareSlot.requestAtom, registry.get(atoms.compareRequestAtom))
  atoms.compareSlot.pin(registry)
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
    expect(pairToSelect(models, { modelA: 'gone', modelB: 'a' })).toEqual({ modelA: 'b', modelB: 'a' })
    expect(pairToSelect(undefined, { modelA: 'x', modelB: 'y' })).toBeNull()
  })
})

describe('compare request atom', () => {
  it('does not re-request when the payload only reports the server-selected pair', async () => {
    const compare = vi.fn(async () => payload('a', 'b'))
    const { registry, compareSlot, compareRequestAtom } = setup(compare)
    await vi.waitFor(() => expect(registry.get(compareSlot.resultAtom)._tag).toBe('Success'))
    expect(registry.get(compareRequestAtom).pair).toBeUndefined()
    expect(compare).toHaveBeenCalledTimes(1)
  })

  it('corrects a picked pair that the loaded models do not offer, without writing it back', async () => {
    const compare = vi.fn(async () => payload('a', 'b', 'c'))
    const { registry, select, compareSlot, compareRequestAtom, compareSelectionAtom } = setup(compare)
    registry.set(compareSelectionAtom, { modelA: 'gone', modelB: 'c' })
    select()
    await vi.waitFor(() => expect(registry.get(compareSlot.resultAtom)._tag).toBe('Success'))
    expect(registry.get(compareRequestAtom).pair).toEqual({ modelA: 'a', modelB: 'c' })
    expect(registry.get(compareSelectionAtom)).toEqual({ modelA: 'gone', modelB: 'c' })
  })

  it('seeds a scope change with the pair that was showing', async () => {
    const compare = vi.fn(async () => payload('b', 'a'))
    const { registry, select, compareSlot, compareRequestAtom } = setup(compare)
    await vi.waitFor(() => expect(registry.get(compareSlot.resultAtom)._tag).toBe('Success'))
    registry.set(periodAtom, 'week')
    select()
    expect(registry.get(compareRequestAtom)).toEqual({
      scope: { period: 'week' },
      pair: { modelA: 'b', modelB: 'a' },
    })
    registry.set(periodAtom, 'today')
  })

  it('starts a project from its own default pair and drops the pick made elsewhere', async () => {
    const compare = vi.fn(async () => payload('a', 'b'))
    const { registry, select, compareSlot, compareRequestAtom, compareSelectionAtom, compareProjectAtom } =
      setup(compare)
    await vi.waitFor(() => expect(registry.get(compareSlot.resultAtom)._tag).toBe('Success'))
    registry.set(compareSelectionAtom, { modelA: 'b', modelB: 'a' })
    select()
    await vi.waitFor(() => expect(registry.get(compareSlot.resultAtom)._tag).toBe('Success'))

    registry.set(compareProjectAtom, project)
    expect(registry.get(compareRequestAtom)).toEqual({ scope: { period: 'today' }, projectKey: project.key })
    select()
    await vi.waitFor(() => expect(compare).toHaveBeenLastCalledWith({ period: 'today' }, undefined, project.key))

    registry.set(compareProjectAtom, null)
    expect(registry.get(compareRequestAtom)).toEqual({ scope: { period: 'today' } })
  })

  it('never shows a late response for the project that was left', async () => {
    const pending = new Map<string | undefined, (value: ComparePayload) => void>()
    const compare = vi.fn(
      (_scope: OverviewScope, _pair?: ComparePair, projectKey?: string) =>
        new Promise<ComparePayload>(resolve => pending.set(projectKey, resolve)),
    )
    const { registry, select, compareSlot, compareProjectAtom } = setup(compare)
    await vi.waitFor(() => expect(pending.has(undefined)).toBe(true))
    registry.set(compareProjectAtom, project)
    select()
    await vi.waitFor(() => expect(pending.has(project.key)).toBe(true))

    pending.get(project.key)?.(payload('c', 'd'))
    await vi.waitFor(() => expect(registry.get(compareSlot.resultAtom)._tag).toBe('Success'))
    pending.get(undefined)?.(payload('a', 'b'))
    await Promise.resolve()
    expect(AsyncResult.getOrThrow(registry.get(compareSlot.resultAtom))).toEqual(payload('c', 'd'))
  })
})
