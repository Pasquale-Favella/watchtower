import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { keepAliveFamily } from '@/renderer/features/workspace/model-picker/inspection-family.js'
import { remoteOf } from '@/renderer/platform/hooks/use-remote-query.js'
import { remoteData } from '@/renderer/platform/lib/remote.js'

async function waitUntil(check: () => boolean) {
  const deadline = Date.now() + 2000
  while (!check() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5))
  expect(check()).toBe(true)
}

/** Inspection responses that the test releases one at a time, in request order. */
function scriptedInspection() {
  const requests: Array<{ readonly succeed: (value: string) => void; readonly fail: () => void }> = []
  return {
    load: () =>
      Effect.tryPromise({
        try: () =>
          new Promise<string>((resolve, reject) => {
            requests.push({ succeed: resolve, fail: () => reject(new Error('unreachable agent')) })
          }),
        catch: cause => (cause instanceof Error ? cause : new Error(String(cause))),
      }),
    succeed: (value: string) => requests.shift()?.succeed(value),
    fail: () => requests.shift()?.fail(),
    started: () => requests.length,
  }
}

describe('keyed connection inspection cache', () => {
  it('retains one atom per connection id', () => {
    const scripted = scriptedInspection()
    const inspection = keepAliveFamily(() => Atom.make(scripted.load()))
    expect(inspection('codex-local')).toBe(inspection('codex-local'))
    expect(inspection('codex-local')).not.toBe(inspection('claude-local'))
  })

  it('reports pending with no value before the first inspection completes', () => {
    const registry = AtomRegistry.make()
    const scripted = scriptedInspection()
    const atom = keepAliveFamily(() => Atom.make(scripted.load()))('codex-local')
    registry.mount(atom)
    expect(remoteOf(registry.get(atom))).toEqual({ _tag: 'Loading' })
    expect(registry.get(atom).waiting).toBe(true)
  })

  it('keeps the last value on screen while a refresh is in flight', async () => {
    const registry = AtomRegistry.make()
    const scripted = scriptedInspection()
    const atom = keepAliveFamily(() => Atom.make(scripted.load()))('codex-local')
    registry.mount(atom)
    scripted.succeed('first')
    await waitUntil(() => remoteData(remoteOf(registry.get(atom))) === 'first')

    registry.refresh(atom)
    expect(remoteOf(registry.get(atom))).toEqual({ _tag: 'Ready', data: 'first', refreshing: true, staleError: null })

    scripted.succeed('second')
    await waitUntil(() => remoteData(remoteOf(registry.get(atom))) === 'second')
    expect(remoteOf(registry.get(atom))).toEqual({ _tag: 'Ready', data: 'second', refreshing: false, staleError: null })
  })

  it('keeps the earlier value as stale when a later refresh fails', async () => {
    const registry = AtomRegistry.make()
    const scripted = scriptedInspection()
    const atom = keepAliveFamily(() => Atom.make(scripted.load()))('codex-local')
    registry.mount(atom)
    scripted.succeed('first')
    await waitUntil(() => remoteData(remoteOf(registry.get(atom))) === 'first')

    registry.refresh(atom)
    scripted.fail()
    await waitUntil(() => registry.get(atom)._tag === 'Failure' && !registry.get(atom).waiting)
    expect(remoteOf(registry.get(atom))).toEqual({
      _tag: 'Ready',
      data: 'first',
      refreshing: false,
      staleError: { kind: 'failed', message: 'unreachable agent' },
    })
  })

  it('reports failure only when no earlier value exists', async () => {
    const registry = AtomRegistry.make()
    const scripted = scriptedInspection()
    const atom = keepAliveFamily(() => Atom.make(scripted.load()))('codex-local')
    registry.mount(atom)
    scripted.fail()
    await waitUntil(() => registry.get(atom)._tag === 'Failure')
    expect(remoteOf(registry.get(atom))).toEqual({
      _tag: 'Failed',
      error: { kind: 'failed', message: 'unreachable agent' },
    })
  })

  it('keeps a completed inspection after its last subscriber leaves, so switching back is instant', async () => {
    const registry = AtomRegistry.make()
    const scripted = scriptedInspection()
    const inspection = keepAliveFamily(() => Atom.make(scripted.load()))
    const unmount = registry.mount(inspection('codex-local'))
    scripted.succeed('cached')
    await waitUntil(() => remoteData(remoteOf(registry.get(inspection('codex-local')))) === 'cached')
    unmount()

    expect(remoteOf(registry.get(inspection('codex-local')))).toEqual({
      _tag: 'Ready',
      data: 'cached',
      refreshing: false,
      staleError: null,
    })
    expect(scripted.started()).toBe(0)
  })
})
