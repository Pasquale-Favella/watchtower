import * as Effect from 'effect/Effect'
import { readdir } from 'fs/promises'

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause), { cause })
}

/** Only for native IO leaves: uninterruptible, so an interruption lands after the pending IO settles. */
export function scanIo<A>(operation: () => Promise<A>): Effect.Effect<A, Error> {
  return Effect.uninterruptible(Effect.tryPromise({ try: operation, catch: toError }))
}

export function readDirectoryOrEmpty(path: string): Effect.Effect<string[], Error> {
  return scanIo(() => readdir(path)).pipe(Effect.catch(() => Effect.succeed<string[]>([])))
}

/**
 * A plain JavaScript loop holds the thread and cannot be interrupted; yielding every `every` calls lets an
 * interrupt land cheaply.
 */
export function makeYieldPoint(every = 512): Effect.Effect<void> {
  let calls = 0
  return Effect.suspend(() => (++calls % every === 0 ? Effect.yieldNow : Effect.void))
}
