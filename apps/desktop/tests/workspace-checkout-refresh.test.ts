import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Option from 'effect/Option'
import * as Queue from 'effect/Queue'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import * as Stream from 'effect/Stream'

import {
  CHECKOUT_INSPECTION_KEY,
  checkoutInspectionKey,
  createCheckoutRefreshAtoms,
  parseCheckoutInspectionKey,
} from '@/renderer/features/workspace/right-panel/checkout-refresh-atoms.js'

const main = { projectId: 'project-1' } as CheckoutScope
const worktree = { projectId: 'project-1', checkoutId: 'checkout-2' } as CheckoutScope

const setup = Effect.gen(function* () {
  const focus = yield* Queue.unbounded<string>()
  const runs = Atom.family<string, Atom.Writable<string>>(() => Atom.make(''))
  const registry = yield* Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make()),
    registry => Effect.sync(() => registry.dispose()),
  )
  const factory = Atom.context()
  const atoms = createCheckoutRefreshAtoms(factory, {
    windowFocus: Stream.fromQueue(focus),
    taskRuns: runs,
    settleDelay: 0,
  })
  /** A read tagged like a checkout's inspection reads, counting its refreshes: 0 at first, one more per refresh. */
  const revisionAtom = Atom.family((checkoutKey: string) =>
    factory.withReactivity([CHECKOUT_INSPECTION_KEY, checkoutKey])(
      Atom.readable(get => Option.match(get.self<number>(), { onNone: () => 0, onSome: revision => revision + 1 })),
    ),
  )
  const follow = (scope: CheckoutScope) => {
    const atom = revisionAtom(checkoutInspectionKey(scope))
    registry.mount(atom)
    return () => registry.get(atom)
  }
  /** Subscribes now; the returned effect waits until the checkout's revision reaches `revision`. */
  const revisionReaches = (scope: CheckoutScope, revision: number) =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<number>()
      const stop = registry.subscribe(
        revisionAtom(checkoutInspectionKey(scope)),
        current => {
          if (current >= revision) Deferred.doneUnsafe(reached, Exit.succeed(current))
        },
        { immediate: true },
      )
      return Deferred.await(reached).pipe(Effect.ensuring(Effect.sync(stop)))
    })
  return { atoms, factory, focus, registry, runs, follow, revisionReaches }
})

describe('checkout refresh', () => {
  it.effect('moves one checkout revision for its own key and every revision for the shared key', () =>
    Effect.gen(function* () {
      const { atoms, registry, follow } = yield* setup
      const mainRevision = follow(main)
      const worktreeRevision = follow(worktree)
      expect([mainRevision(), worktreeRevision()]).toEqual([0, 0])

      registry.set(atoms.refreshCheckoutAtom, checkoutInspectionKey(main))
      expect([mainRevision(), worktreeRevision()]).toEqual([1, 0])

      registry.set(atoms.refreshCheckoutAtom, CHECKOUT_INSPECTION_KEY)
      expect([mainRevision(), worktreeRevision()]).toEqual([2, 1])
    }),
  )

  it.effect('refreshes every checkout on window focus while the focus refresh is mounted', () =>
    Effect.gen(function* () {
      const { atoms, focus, registry, follow, revisionReaches } = yield* setup
      const mainRevision = follow(main)
      registry.mount(atoms.checkoutFocusRefreshAtom)

      const refreshed = yield* revisionReaches(main, 1)
      yield* Queue.offer(focus, 'focus')
      expect(yield* refreshed).toBe(1)
      expect(mainRevision()).toBe(1)
    }),
  )

  it.effect('refreshes the checkout after a Run of its Task changes status, not when it starts following', () =>
    Effect.gen(function* () {
      const { atoms, registry, runs, follow, revisionReaches } = yield* setup
      registry.set(runs('task-1'), 'run-1:running')
      const worktreeRevision = follow(worktree)
      const mainRevision = follow(main)
      registry.mount(atoms.checkoutRunRefreshAtom(JSON.stringify(['task-1', checkoutInspectionKey(worktree)])))
      expect(worktreeRevision()).toBe(0)

      const refreshed = yield* revisionReaches(worktree, 1)
      registry.set(runs('task-1'), 'run-1:completed')
      expect(yield* refreshed).toBe(1)
      expect(mainRevision()).toBe(0)
    }),
  )

  it('round-trips a checkout key to its scope', () => {
    expect(parseCheckoutInspectionKey(checkoutInspectionKey(worktree))).toEqual(worktree)
    expect(parseCheckoutInspectionKey(checkoutInspectionKey(main))).toEqual(main)
  })
})
