import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'

/**
 * The main isolate's quit, as a service of the main runtime. Once {@link ShutdownGate} `begin` runs, the work it guards
 * is interrupted and new guarded work does not start. Interruption is the typed outcome: the caller sees an
 * interrupt-only cause, which the RPC boundary propagates and the operational log does not report as a failure.
 *
 * Guard the work that starts agent or CLI processes (connection inspections, harness probes, the spawner itself), so a
 * quit does not spend its runtime budget waiting for processes it started after it began.
 */
export class ShutdownGate extends Context.Service<
  ShutdownGate,
  {
    /** Begins the quit: interrupts guarded work in flight. Idempotent; it does not wait for that work to unwind. */
    readonly begin: Effect.Effect<void>
    /** Whether the quit has begun. */
    readonly begun: Effect.Effect<boolean>
    /** Runs `effect` until it ends or the quit begins, whichever comes first; once the quit has begun it never starts. */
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

/** The spawner with every spawn refused (interrupted) once the quit has begun. */
export function guardSpawner(
  spawner: ChildProcessSpawner.ChildProcessSpawner['Service'],
  gate: ShutdownGate['Service'],
): ChildProcessSpawner.ChildProcessSpawner['Service'] {
  return ChildProcessSpawner.make(command => gate.guard(spawner.spawn(command)))
}
