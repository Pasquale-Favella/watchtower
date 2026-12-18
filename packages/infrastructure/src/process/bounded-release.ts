import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import type * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Option from 'effect/Option'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'
import * as Scope from 'effect/Scope'

/**
 * Upper bound on releasing one spawned child. Effect's Node spawner runs `taskkill` with no timeout on Windows and then
 * waits for the leader's exit, so a stuck kill would otherwise hold whatever scope owns the child (a probe, a run, the
 * main runtime at quit). With `forceKillAfter` of one second the spawner's own escalation needs about two seconds.
 */
export const CHILD_RELEASE_TIMEOUT_MS = 3_000

/**
 * Closes `scope` and waits at most `timeoutMs` on the Effect Clock. Finalizers run uninterruptibly, so a timeout
 * around `Scope.close` itself would wait for the stuck finalizer anyway: the close runs in its own fiber, which keeps
 * running unobserved once the deadline passes (a late `taskkill` still finishes). Resolves whether the close settled.
 */
export const closeScopeWithin = Effect.fnUntraced(function* (
  scope: Scope.Closeable,
  exit: Exit.Exit<unknown, unknown>,
  timeoutMs: number,
): Effect.fn.Return<boolean> {
  // Detached on purpose: the close must outlive this wait, and nothing can interrupt a running finalizer anyway.
  const closing = yield* Effect.forkDetach(Scope.close(scope, exit))
  const settled = yield* Fiber.await(closing).pipe(Effect.timeoutOption(Duration.millis(timeoutMs)))
  if (Option.isNone(settled))
    yield* Effect.logWarning('process.release').pipe(
      Effect.annotateLogs({ outcome: 'deadline', durationMs: timeoutMs }),
    )
  return Option.isSome(settled)
})

/**
 * Runs `effect` in its own fiber whose stop, when `scope` closes, is bounded: the fiber is interrupted and awaited for
 * at most `timeoutMs`. Use it for work that owns a child process, so the child's kill runs beside the scope's other
 * finalizers (in a `parallel` scope) and cannot hang them.
 */
export const forkWithBoundedStop = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  scope: Scope.Scope,
  timeoutMs: number,
): Effect.Effect<Fiber.Fiber<A, E>, never, R> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      // Detached on purpose: the scope's finalizer below owns its stop, bounded, instead of an unbounded join.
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

/**
 * The spawner with every child's release bounded by {@link closeScopeWithin}: each child is spawned into its own scope,
 * closed with the caller's scope but waited on for at most `timeoutMs`. Wrapping on our side keeps the official spawner
 * (and its process-group teardown) unchanged.
 */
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
