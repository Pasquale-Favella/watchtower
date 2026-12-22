import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import type * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Option from 'effect/Option'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'
import * as Scope from 'effect/Scope'

/**
 * Effect's Node spawner runs `taskkill` without a timeout on Windows and then waits for the leader's exit, so a
 * stuck kill would hold the scope that owns the child. With a `forceKillAfter` of one second its own escalation
 * needs about two seconds.
 */
export const CHILD_RELEASE_TIMEOUT_MS = 3_000

/**
 * Finalizers run uninterruptibly, so a timeout around `Scope.close` itself would still wait for a stuck one: the
 * close runs in its own fiber and continues after the deadline. Resolves whether the close settled.
 */
export const closeScopeWithin = Effect.fnUntraced(function* (
  scope: Scope.Closeable,
  exit: Exit.Exit<unknown, unknown>,
  timeoutMs: number,
): Effect.fn.Return<boolean> {
  // Detached on purpose: the close must outlive this wait.
  const closing = yield* Effect.forkDetach(Scope.close(scope, exit))
  const settled = yield* Fiber.await(closing).pipe(Effect.timeoutOption(Duration.millis(timeoutMs)))
  if (Option.isNone(settled))
    yield* Effect.logWarning('process.release').pipe(
      Effect.annotateLogs({ outcome: 'deadline', durationMs: timeoutMs }),
    )
  return Option.isSome(settled)
})

/**
 * For work that owns a child process: its kill runs beside the finalizers of a `parallel` scope and cannot hang
 * them.
 */
export const forkWithBoundedStop = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  scope: Scope.Scope,
  timeoutMs: number,
): Effect.Effect<Fiber.Fiber<A, E>, never, R> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      // Detached on purpose: the finalizer below bounds its stop, where a join would not.
      const fiber = yield* Effect.forkDetach(effect)
      yield* Scope.addFinalizer(
        scope,
        Effect.suspend(() => {
          fiber.interruptUnsafe()
          return Fiber.await(fiber).pipe(Effect.timeoutOption(Duration.millis(timeoutMs)))
        }),
      )
      return fiber
    }),
  )

/** Each child gets its own scope, closed with the caller's scope but waited on for at most `timeoutMs`. */
export function withBoundedRelease(
  spawner: ChildProcessSpawner.ChildProcessSpawner['Service'],
  timeoutMs: number = CHILD_RELEASE_TIMEOUT_MS,
): ChildProcessSpawner.ChildProcessSpawner['Service'] {
  return ChildProcessSpawner.make(command =>
    Effect.uninterruptibleMask(restore =>
      Effect.gen(function* () {
        const child = yield* Scope.make()
        yield* Effect.addFinalizer(exit => Effect.asVoid(closeScopeWithin(child, exit, timeoutMs)))
        return yield* restore(spawner.spawn(command).pipe(Scope.provide(child)))
      }),
    ),
  )
}
