import type {
  CheckoutScope,
  DiffFile,
  FilePatch,
  FilePatchRequest,
} from '@watchtower/shared/schemas/checkout-inspection'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import * as Stream from 'effect/Stream'

import {
  checkoutInspectionKey,
  createCheckoutRefreshAtoms,
} from '@/renderer/features/workspace/right-panel/checkout-refresh-atoms.js'
import { createDiffPatchesFamily, diffPatchesKey } from '@/renderer/features/workspace/right-panel/diff-patch-atoms.js'

const scope = { projectId: 'project-1' } as CheckoutScope
const source = { id: 'working-tree', kind: 'working-tree', baseRef: null, headRef: null } as const
const file = (path: string) => ({ path }) as DiffFile
const patchOf = (path: string, version: number) => ({ path, version }) as unknown as FilePatch

/** Every read waits until the test answers it; `answer` settles the oldest open read of a path. */
const setup = Effect.gen(function* () {
  const registry = yield* Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make()),
    registry => Effect.sync(() => registry.dispose()),
  )
  const factory = Atom.context()
  const refresh = createCheckoutRefreshAtoms(factory, {
    windowFocus: Stream.never,
    taskRuns: () => Atom.make(''),
    settleDelay: 0,
  })
  const open: Array<{ readonly request: FilePatchRequest; readonly resolve: (patch: FilePatch) => void }> = []
  const family = createDiffPatchesFamily(factory, (_registry, request) => {
    return new Promise<FilePatch>(resolve => {
      open.push({ request, resolve })
    })
  })
  const atom = family(diffPatchesKey(scope, source, false))
  registry.mount(atom)
  const updates: Array<ReadonlyMap<string, unknown>> = []
  registry.subscribe(atom, patches => updates.push(patches.files))
  const answer = (path: string, version: number) =>
    Effect.sync(() => {
      const index = open.findIndex(read => read.request.path === path)
      const [read] = open.splice(index, 1)
      if (!read) throw new Error(`no open read for ${path}`)
      read.resolve(patchOf(path, version))
    })
  /** Lets every promise chain started so far run to its end: reads settle through a few promise steps. */
  const settle = Effect.promise(async () => {
    for (let step = 0; step < 20; step++) await Promise.resolve()
  })
  return { registry, atom, open, updates, answer, settle, refresh }
})

describe('diff patches', () => {
  it.effect('keeps four reads in flight and commits a batch as one update', () =>
    Effect.gen(function* () {
      const { registry, atom, open, updates, answer, settle } = yield* setup
      registry.get(atom).request(['a', 'b', 'c', 'd', 'e'].map(file))
      expect(open.map(read => read.request.path)).toHaveLength(4)

      for (const path of open.map(read => read.request.path)) yield* answer(path, 1)
      yield* settle
      expect(open).toHaveLength(1)
      yield* answer(open[0]?.request.path ?? '', 1)
      yield* settle
      expect(updates).toHaveLength(1)
      expect([...registry.get(atom).files.keys()].sort()).toEqual(['a', 'b', 'c', 'd', 'e'])
    }),
  )

  it.effect('does not read a loaded patch again unless forced', () =>
    Effect.gen(function* () {
      const { registry, atom, open, answer, settle } = yield* setup
      registry.get(atom).request([file('a')])
      yield* answer('a', 1)
      yield* settle
      registry.get(atom).request([file('a')])
      expect(open).toHaveLength(0)
      registry.get(atom).request([file('a')], true)
      expect(open).toHaveLength(1)
    }),
  )

  it.effect('rereads every requested patch on a checkout refresh, keeping the loaded ones meanwhile', () =>
    Effect.gen(function* () {
      const { registry, atom, open, answer, settle, refresh } = yield* setup
      registry.get(atom).request([file('a'), file('b')])
      yield* answer('a', 1)
      yield* answer('b', 1)
      yield* settle

      registry.set(refresh.refreshCheckoutAtom, checkoutInspectionKey(scope))
      yield* settle
      expect(open.map(read => read.request.path).sort()).toEqual(['a', 'b'])
      expect(registry.get(atom).files.get('a')).toEqual({ data: patchOf('a', 1) })

      yield* answer('a', 2)
      yield* answer('b', 2)
      yield* settle
      expect(registry.get(atom).files.get('a')).toEqual({ data: patchOf('a', 2) })
    }),
  )

  it.effect('drops a read that settles after a refresh superseded it', () =>
    Effect.gen(function* () {
      const { registry, atom, open, answer, settle, refresh } = yield* setup
      registry.get(atom).request([file('a')])
      registry.set(refresh.refreshCheckoutAtom, checkoutInspectionKey(scope))
      yield* settle
      expect(open).toHaveLength(2)
      yield* answer('a', 1)
      yield* settle
      expect(registry.get(atom).files.has('a')).toBe(false)
      yield* answer('a', 2)
      yield* settle
      expect(registry.get(atom).files.get('a')).toEqual({ data: patchOf('a', 2) })
    }),
  )
})
