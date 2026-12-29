import type { ComparePayload, CompareRequest } from '@watchtower/shared/schemas/compare'
import * as Effect from 'effect/Effect'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createCompareAtoms, createCompareQuery } from '../src/renderer/features/compare/compare-atoms.js'
import { periodAtom, providerAtom } from '../src/renderer/platform/atoms/scope-atoms.js'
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

const project = { key: '/a/src', name: 'src', path: '/a/src', orphanProvider: null }

const payload = (...names: string[]): ComparePayload => {
  const [a = 'a', b = 'b'] = names
  return {
    models: names.map(model),
    report: { modelA: model(a), modelB: model(b), metrics: [], categories: [], workingStyle: [] },
    projects: [],
  }
}

const registries: AtomRegistry.AtomRegistry[] = []
function setup(compare: (request: CompareRequest) => Promise<ComparePayload | null>) {
  const registry = AtomRegistry.make()
  registries.push(registry)
  const client = makeAnalyticsRpcTestClient(Atom.context(), { compare })
  const ended: CompareRequest[] = []
  const query = createCompareQuery(client.runtime, request =>
    Effect.flatMap(client, service => service('compare:view', request)).pipe(
      Effect.onExit(() => Effect.sync(() => ended.push(request))),
    ),
  )
  const atoms = createCompareAtoms(query)
  atoms.compareSlot.pin(registry)
  let selections = 0
  // Mirrors useCompareStore, which selects every new request; the cap turns an endless loop into a failed assertion.
  registry.subscribe(
    atoms.compareRequestAtom,
    request => {
      if (++selections <= 20) registry.set(atoms.compareSlot.requestAtom, request)
    },
    { immediate: true },
  )
  const loaded = () => vi.waitFor(() => expect(registry.get(atoms.compareSlot.resultAtom)._tag).toBe('Success'))
  return { registry, loaded, ended, ...atoms }
}

afterEach(() => {
  for (const registry of registries.splice(0)) registry.dispose()
})

const picked = { modelA: 'b', modelB: 'a' }

describe('compare request atom', () => {
  it('does not re-request when the payload only reports the server-selected pair', async () => {
    const compare = vi.fn(async () => payload('a', 'b'))
    const { registry, loaded, compareRequestAtom } = setup(compare)
    await loaded()
    expect(registry.get(compareRequestAtom).pair).toBeUndefined()
    expect(compare).toHaveBeenCalledTimes(1)
  })

  it('requests a pick once per scope that lacks one of its models, and keeps it for the way back', async () => {
    const compare = vi.fn(async ({ scope }: CompareRequest) =>
      scope.period === 'week' ? payload('c', 'd', 'a') : payload('b', 'a'),
    )
    const { registry, loaded, compareSelectionAtom } = setup(compare)
    await loaded()
    registry.set(compareSelectionAtom, picked)
    await loaded()
    registry.set(periodAtom, 'week')
    await loaded()
    registry.set(periodAtom, 'today')
    await loaded()
    expect(compare.mock.calls.map(([request]) => request)).toEqual([
      { scope: { period: 'today' } },
      { scope: { period: 'today' }, pair: picked },
      { scope: { period: 'week' }, pair: picked },
      { scope: { period: 'today' }, pair: picked },
    ])
  })

  it('settles on a provider with one model, and on a refresh that drops a picked model', async () => {
    let today = payload('b', 'a')
    const compare = vi.fn(async ({ scope }: CompareRequest) =>
      scope.provider === 'codex' ? { ...payload('c'), report: null } : today,
    )
    const { registry, loaded, compareSlot, compareSelectionAtom } = setup(compare)
    registry.set(compareSelectionAtom, picked)
    await loaded()
    today = payload('c', 'a')
    registry.set(compareSlot.refreshAtom, undefined)
    await vi.waitFor(() => expect(AsyncResult.getOrThrow(registry.get(compareSlot.resultAtom))).toEqual(today))
    const before = compare.mock.calls.length
    registry.set(providerAtom, 'codex')
    await loaded()
    expect(compare).toHaveBeenCalledTimes(before + 1)
    expect(compare).toHaveBeenLastCalledWith({ scope: { period: 'today', provider: 'codex' }, pair: picked })
  })

  it('seeds a scope change with the pair that was showing', async () => {
    const compare = vi.fn(async ({ scope }: CompareRequest) =>
      scope.period === 'week' ? payload('c', 'a') : payload('b', 'a'),
    )
    const { registry, loaded } = setup(compare)
    await loaded()
    registry.set(periodAtom, 'week')
    await loaded()
    expect(compare).toHaveBeenCalledTimes(2)
    expect(compare).toHaveBeenLastCalledWith({ scope: { period: 'week' }, pair: picked })
  })

  it('starts a project from its own default pair and drops the pick made elsewhere', async () => {
    const compare = vi.fn(async () => payload('a', 'b'))
    const { registry, loaded, compareRequestAtom, compareSelectionAtom, compareProjectAtom } = setup(compare)
    await loaded()
    registry.set(compareSelectionAtom, picked)
    await loaded()

    registry.set(compareProjectAtom, project)
    await loaded()
    expect(compare).toHaveBeenLastCalledWith({ scope: { period: 'today' }, projectKey: project.key })

    registry.set(compareProjectAtom, null)
    expect(registry.get(compareRequestAtom)).toEqual({ scope: { period: 'today' } })
  })

  it('keeps the last project list while another request loads and after it fails', async () => {
    let fail: (cause: Error) => void = () => {}
    const compare = vi.fn(({ projectKey }: CompareRequest) =>
      projectKey === undefined
        ? Promise.resolve({ ...payload('a', 'b'), projects: [project] })
        : new Promise<ComparePayload>((_resolve, reject) => {
            fail = reject
          }),
    )
    const { registry, loaded, compareSlot, compareProjectAtom, compareProjectsAtom } = setup(compare)
    registry.mount(compareProjectsAtom)
    await loaded()
    registry.set(compareProjectAtom, project)
    await vi.waitFor(() => expect(compare).toHaveBeenCalledTimes(2))
    expect(registry.get(compareSlot.resultAtom)._tag).toBe('Initial')
    expect(registry.get(compareProjectsAtom)).toEqual([project])
    fail(new Error('unavailable'))
    await vi.waitFor(() => expect(registry.get(compareSlot.resultAtom)._tag).toBe('Failure'))
    expect(registry.get(compareProjectsAtom)).toEqual([project])
  })

  it('never shows a late response for the project that was left', async () => {
    const pending = new Map<string | undefined, (value: ComparePayload) => void>()
    const compare = vi.fn(
      ({ projectKey }: CompareRequest) => new Promise<ComparePayload>(resolve => pending.set(projectKey, resolve)),
    )
    const { registry, loaded, ended, compareSlot, compareProjectAtom } = setup(compare)
    await vi.waitFor(() => expect(pending.has(undefined)).toBe(true))
    registry.set(compareProjectAtom, project)
    await vi.waitFor(() => expect(pending.has(project.key)).toBe(true))

    pending.get(project.key)?.(payload('c', 'd'))
    await loaded()
    pending.get(undefined)?.(payload('a', 'b'))
    await vi.waitFor(() => expect(ended).toContainEqual({ scope: { period: 'today' } }))
    expect(AsyncResult.getOrThrow(registry.get(compareSlot.resultAtom))).toEqual(payload('c', 'd'))
  })
})
