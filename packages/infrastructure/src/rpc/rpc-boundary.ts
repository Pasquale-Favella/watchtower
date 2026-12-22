import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'

/** Only fixed messages cross the wire (ADR 0034, ADR 0037). */
export interface RpcBoundaryOptions<X, E> {
  /** Operational log name, e.g. `rpc.workspace`. */
  readonly op: string
  /** `undefined` marks the failure unexpected, so it is logged. */
  readonly expected: (error: X) => E | undefined
  readonly unexpected: () => E
  /** Without it, an interruption-only cause propagates so a closed caller cancels its work. */
  readonly interrupted?: (() => E) | undefined
}

export interface RpcBoundary<X, E> {
  readonly effect: <A, R>(self: Effect.Effect<A, X, R>) => Effect.Effect<A, E, R>
  readonly stream: <A, R>(self: Stream.Stream<A, X, R>) => Stream.Stream<A, E, R>
  readonly fromCause: (cause: Cause.Cause<X>) => Effect.Effect<never, E>
}

export function rpcBoundary<X, E>(options: RpcBoundaryOptions<X, E>): RpcBoundary<X, E> {
  const logged = (cause: Cause.Cause<unknown>, kind: 'defect' | 'unexpected-failure', error: E) =>
    Effect.logError(`${options.op} ${kind}`, cause).pipe(
      Effect.annotateLogs({ event: 'rpc.boundary', op: options.op, kind }),
      Effect.andThen(Effect.fail(error)),
    )

  const fromCause = (cause: Cause.Cause<X>): Effect.Effect<never, E> => {
    const found = Cause.findError(cause)
    if (found._tag === 'Success') {
      const mapped = options.expected(found.success)
      if (mapped === undefined) return logged(cause, 'unexpected-failure', options.unexpected())
      return Cause.hasDies(cause) ? logged(cause, 'defect', mapped) : Effect.fail(mapped)
    }
    if (Cause.hasInterruptsOnly(cause))
      return options.interrupted ? Effect.fail(options.interrupted()) : Effect.interrupt
    return logged(cause, 'defect', options.unexpected())
  }

  return {
    effect: self => Effect.catchCause(self, fromCause),
    stream: self => Stream.catchCause(self, cause => Stream.fromEffect(fromCause(cause))),
    fromCause,
  }
}
