import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'

/**
 * After `begin`, guarded work is interrupted and cannot start; callers see an interrupt-only cause,
 * not a failure. Guard whatever starts agent or CLI processes, so a quit never waits for them.
 */
export class ShutdownGate extends Context.Service<
  ShutdownGate,
  {
    /** Idempotent; does not wait for the guarded work to unwind. */
    readonly begin: Effect.Effect<void>
    readonly begun: Effect.Effect<boolean>
    /** Never starts once the quit has begun. */
    readonly guard: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  }
>()('watchtower/main/ShutdownGate') {
  static readonly layer: Layer.Layer<ShutdownGate> = Layer.effect(
    ShutdownGate,
    Effect.gen(function* () {
      const quitting = yield* Deferred.make<undefined>()
      const interruptOnQuit = Effect.andThen(Deferred.await(quitting), Effect.interrupt)
      return ShutdownGate.of({
        begin: Effect.asVoid(Deferred.succeed(quitting, undefined)),
        begun: Deferred.isDone(quitting),
        guard: effect =>
          Effect.flatMap(Deferred.isDone(quitting), begun =>
            begun ? Effect.interrupt : Effect.raceFirst(effect, interruptOnQuit),
          ),
      })
    }),
  )
}

export function guardSpawner(
  spawner: ChildProcessSpawner.ChildProcessSpawner['Service'],
  gate: ShutdownGate['Service'],
): ChildProcessSpawner.ChildProcessSpawner['Service'] {
  return ChildProcessSpawner.make(command => gate.guard(spawner.spawn(command)))
}
