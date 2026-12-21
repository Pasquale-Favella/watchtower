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
  createPullRequestRefreshAtoms,
  pullRequestsKey,
} from '@/renderer/features/workspace/pull-requests/pull-request-refresh-atoms.js'

const scope = { projectId: 'project-1' } as CheckoutScope
const other = { projectId: 'project-1', checkoutId: 'checkout-2' } as CheckoutScope

const setup = Effect.gen(function* () {
  const ticks = yield* Queue.unbounded<string>()
  const focus = yield* Queue.unbounded<string>()
  let visible = true
  /** One element each time the poll checks whether the window is visible. */
  const checks = yield* Queue.unbounded<boolean>()
  const registry = yield* Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make()),
    registry => Effect.sync(() => registry.dispose()),
  )
  const factory = Atom.context()
  const atoms = createPullRequestRefreshAtoms(factory, {
    ticks: Stream.fromQueue(ticks),
    windowFocus: Stream.fromQueue(focus),
    documentVisible: () => {
      Queue.offerUnsafe(checks, visible)
      return visible
    },
  })
  /** Stands in for a pull request read: it counts the refreshes of its key. */
  const reads = Atom.family((key: string) =>
    factory.withReactivity([key])(
      Atom.readable(get => Option.match(get.self<number>(), { onNone: () => 0, onSome: count => count + 1 })),
    ),
  )
  const follow = (target: CheckoutScope) => {
    const atom = reads(pullRequestsKey(target))
    registry.mount(atom)
    return () => registry.get(atom)
  }
  /** Subscribes now; the returned effect waits until the reads of `target` have refreshed `count` times. */
  const readsReach = (target: CheckoutScope, count: number) =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<number>()
      const stop = registry.subscribe(
        reads(pullRequestsKey(target)),
        current => {
          if (current >= count) Deferred.doneUnsafe(reached, Exit.succeed(current))
        },
        { immediate: true },
      )
      return Deferred.await(reached).pipe(Effect.ensuring(Effect.sync(stop)))
    })
  return {
    atoms,
    registry,
    ticks,
    focus,
    checks,
    follow,
    readsReach,
    hide: () => {
      visible = false
    },
  }
})

describe('pull request refresh', () => {
  it.effect('refreshes only the polled checkout on each poll and window focus', () =>
    Effect.gen(function* () {
      const { atoms, registry, ticks, focus, follow, readsReach } = yield* setup
      const reads = follow(scope)
      const otherReads = follow(other)
      registry.mount(atoms.pullRequestPollAtom(pullRequestsKey(scope)))

      const polled = yield* readsReach(scope, 1)
      yield* Queue.offer(ticks, 'tick')
      expect(yield* polled).toBe(1)

      const focused = yield* readsReach(scope, 2)
      yield* Queue.offer(focus, 'focus')
      expect(yield* focused).toBe(2)
      expect([reads(), otherReads()]).toEqual([2, 0])
    }),
  )

  it.effect('skips polls while the window is hidden and stops when the view is no longer visible', () =>
    Effect.gen(function* () {
      const { atoms, registry, ticks, checks, follow, readsReach, hide } = yield* setup
      const reads = follow(scope)
      const release = registry.mount(atoms.pullRequestPollAtom(pullRequestsKey(scope)))

      hide()
      yield* Queue.offer(ticks, 'tick')
      expect(yield* Queue.take(checks)).toBe(false)
      release()
      yield* Queue.offer(ticks, 'tick')

      const refreshed = yield* readsReach(scope, 1)
      registry.set(atoms.refreshPullRequestsAtom, pullRequestsKey(scope))
      expect(yield* refreshed).toBe(1)
      expect(reads()).toBe(1)
    }),
  )
})
