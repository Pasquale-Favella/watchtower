import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as ChildProcess from 'effect/process/ChildProcess'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'
import * as Scope from 'effect/Scope'
import * as TestClock from 'effect/testing/TestClock'

import {
  CHILD_RELEASE_TIMEOUT_MS,
  closeScopeWithin,
  withBoundedRelease,
} from '../src/infrastructure/process/bounded-release.js'
import { describe, expect, it } from './support/effect.js'

const handle = {} as ChildProcessSpawner.ChildProcessHandle

/** A spawner whose release never returns, as Effect's Node spawner does when `taskkill` hangs. */
const stuckSpawner = (releasing: Deferred.Deferred<undefined>) =>
  ChildProcessSpawner.make(() =>
    Effect.acquireRelease(Effect.succeed(handle), () =>
      Deferred.succeed(releasing, undefined).pipe(Effect.andThen(Effect.never)),
    ),
  )

describe('bounded child release', () => {
  it.effect('a stuck kill holds the owning scope for at most the release deadline', () =>
    Effect.gen(function* () {
      const releasing = yield* Deferred.make<undefined>()
      const spawner = withBoundedRelease(stuckSpawner(releasing))
      const owner = yield* Scope.make()
      yield* spawner.spawn(ChildProcess.make('agent', [])).pipe(Scope.provide(owner))
      const closing = yield* Effect.forkChild(Scope.close(owner, Exit.void))
      yield* Deferred.await(releasing)
      yield* TestClock.adjust(CHILD_RELEASE_TIMEOUT_MS - 1)
      expect(closing.pollUnsafe()).toBeUndefined()
      yield* TestClock.adjust(1)
      yield* Fiber.join(closing)
    }),
  )

  it.effect('reports whether the close settled inside its deadline', () =>
    Effect.gen(function* () {
      const quick = yield* Scope.make()
      yield* Scope.addFinalizer(quick, Effect.void)
      expect(yield* closeScopeWithin(quick, Exit.void, 1_000)).toBe(true)

      const stuck = yield* Scope.make()
      yield* Scope.addFinalizer(stuck, Effect.never)
      const closing = yield* Effect.forkChild(closeScopeWithin(stuck, Exit.void, 1_000))
      yield* TestClock.adjust(1_000)
      expect(yield* Fiber.join(closing)).toBe(false)
    }),
  )
})
