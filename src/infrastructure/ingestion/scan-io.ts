import * as Effect from 'effect/Effect'
import { readdir } from 'fs/promises'

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause), { cause })
}

/** Only a native IO leaf belongs here. Its pending work settles before an
 * interruption of the scan fiber is observed. */
export function scanIo<A>(operation: () => Promise<A>): Effect.Effect<A, Error> {
  return Effect.uninterruptible(Effect.tryPromise({ try: operation, catch: toError }))
}

export function readDirectoryOrEmpty(path: string): Effect.Effect<string[], Error> {
  return scanIo(() => readdir(path)).pipe(Effect.catch(() => Effect.succeed<string[]>([])))
}

/**
 * An interruption point for a long in-memory loop. The run loop only yields
 * between Effect operations, so a loop of plain JavaScript would hold the
 * thread until it finishes. Yielding once every `every` calls lets a pending
 * interrupt land without paying a scheduler hop per item.
 */
export function makeYieldPoint(every = 512): Effect.Effect<void> {
  let calls = 0
  return Effect.suspend(() => (++calls % every === 0 ? Effect.yieldNow : Effect.void))
}
