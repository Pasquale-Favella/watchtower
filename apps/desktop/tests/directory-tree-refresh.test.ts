import type {
  CheckoutScope,
  DirectoryListing,
  ListEntriesRequest,
} from '@watchtower/shared/schemas/checkout-inspection'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import * as Stream from 'effect/Stream'

import {
  CHECKOUT_INSPECTION_KEY,
  checkoutInspectionKey,
  createCheckoutRefreshAtoms,
} from '@/renderer/features/workspace/right-panel/checkout-refresh-atoms.js'
import {
  createDirectoryTreeAtoms,
  type DirectoryTarget,
} from '@/renderer/features/workspace/right-panel/use-directory-tree.js'

const scope = { projectId: 'project-1' } as CheckoutScope
const otherScope = { projectId: 'project-1', checkoutId: 'checkout-2' } as CheckoutScope
const target = (root: string): DirectoryTarget => ({ projectId: scope.projectId, checkoutId: null, root })

function listing(path: string, directories: readonly string[]): DirectoryListing {
  return {
    path,
    entries: directories.map(name => ({
      name,
      path: path ? `${path}/${name}` : name,
      kind: 'directory',
      size: null,
    })),
    truncated: false,
  } as DirectoryListing
}

/** Every folder read waits until the test answers it; `answer` settles the oldest open read of a path. */
const setup = Effect.gen(function* () {
  const registry = yield* Effect.acquireRelease(
    // Node removals run on a microtask, so `settle` also lets an unmounted explorer go.
    Effect.sync(() =>
      AtomRegistry.make({
        scheduleTask: task => {
          let live = true
          queueMicrotask(() => {
            if (live) task()
          })
          return () => {
            live = false
          }
        },
      }),
    ),
    registry => Effect.sync(() => registry.dispose()),
  )
  const factory = Atom.context()
  const refresh = createCheckoutRefreshAtoms(factory, {
    windowFocus: Stream.never,
    taskRuns: () => Atom.make(''),
    settleDelay: 0,
  })
  const open: Array<{ readonly request: ListEntriesRequest; readonly resolve: (listing: DirectoryListing) => void }> =
    []
  const tree = createDirectoryTreeAtoms(
    factory,
    (_registry, request) =>
      new Promise<DirectoryListing>(resolve => {
        open.push({ request, resolve })
      }),
  )
  /** Mounts what `useDirectoryTree` mounts for one explorer; the returned function unmounts it. */
  const mountExplorer = (explorer: DirectoryTarget) =>
    Effect.sync(() => {
      const releases = [
        registry.mount(tree.rootListingAtom(explorer)),
        registry.mount(tree.shownTargetAtom(explorer)),
        registry.mount(tree.checkoutDirectoryRefreshAtom(checkoutInspectionKey(scope))),
      ]
      return () => releases.forEach(release => release())
    })
  const answer = (path: string, directories: readonly string[] = []) =>
    Effect.sync(() => {
      const index = open.findIndex(read => read.request.path === path)
      const [read] = index === -1 ? [] : open.splice(index, 1)
      if (!read) throw new Error(`no open read for ${path}`)
      read.resolve(listing(path, directories))
    })
  /** Lets every promise chain started so far run to its end: reads settle through a few promise steps. */
  const settle = Effect.promise(async () => {
    for (let step = 0; step < 20; step++) await Promise.resolve()
  })
  const openPaths = () => open.map(read => read.request.path).sort()
  /** Explorer `''` with `src` and `src/lib` expanded, so the cache holds three folders. */
  const loadTree = Effect.gen(function* () {
    const unmount = yield* mountExplorer(target(''))
    yield* settle
    yield* answer('', ['src'])
    yield* settle
    void tree.loadDirectory(registry, target(''), 'src')
    yield* answer('src', ['lib'])
    yield* settle
    void tree.loadDirectory(registry, target(''), 'src/lib')
    yield* answer('src/lib')
    yield* settle
    return unmount
  })
  const refreshCheckout = (key: string) =>
    Effect.gen(function* () {
      registry.set(refresh.refreshCheckoutAtom, key)
      yield* settle
    })
  return { registry, tree, open, openPaths, mountExplorer, answer, settle, loadTree, refreshCheckout }
})

describe('directory tree refresh', () => {
  it.effect('mounting an explorer reads only an uncached root and refreshes nothing', () =>
    Effect.gen(function* () {
      const { open, mountExplorer, settle, loadTree } = yield* setup
      const unmount = yield* loadTree
      expect(open).toHaveLength(0)

      yield* mountExplorer(target('src'))
      yield* settle
      expect(open).toHaveLength(0)

      // Showing the tree again after every explorer closed keeps the cached folders.
      unmount()
      yield* settle
      yield* mountExplorer(target(''))
      yield* settle
      expect(open).toHaveLength(0)
    }),
  )

  it.effect('a refresh of the checkout rereads every cached folder of the shown explorers as one generation', () =>
    Effect.gen(function* () {
      const { registry, tree, openPaths, mountExplorer, answer, settle, loadTree, refreshCheckout } = yield* setup
      yield* loadTree
      yield* mountExplorer(target('src'))
      yield* settle

      yield* refreshCheckout(checkoutInspectionKey(scope))
      // Both explorers show src and src/lib: one generation reads each folder once.
      expect(openPaths()).toEqual(['', 'src', 'src/lib'])
      const cached = registry.get(tree.directoryTreeStateAtom(JSON.stringify([scope.projectId, null]))).listings
      expect([...cached.keys()].sort()).toEqual(['', 'src', 'src/lib'])

      yield* answer('', ['src'])
      yield* answer('src', ['lib'])
      yield* answer('src/lib')
      yield* settle
      expect(openPaths()).toEqual([])

      // The shared key refreshes every checkout; another checkout's key refreshes nothing here.
      yield* refreshCheckout(CHECKOUT_INSPECTION_KEY)
      expect(openPaths()).toEqual(['', 'src', 'src/lib'])
      yield* answer('', ['src'])
      yield* answer('src', ['lib'])
      yield* answer('src/lib')
      yield* settle
      yield* refreshCheckout(checkoutInspectionKey(otherScope))
      expect(openPaths()).toEqual([])
    }),
  )

  it.effect('a closed explorer is no longer refreshed', () =>
    Effect.gen(function* () {
      const { openPaths, mountExplorer, settle, loadTree, refreshCheckout } = yield* setup
      const unmountRoot = yield* loadTree
      yield* mountExplorer(target('src'))
      yield* settle
      unmountRoot()
      yield* settle

      yield* refreshCheckout(checkoutInspectionKey(scope))
      expect(openPaths()).toEqual(['src', 'src/lib'])
    }),
  )
})
