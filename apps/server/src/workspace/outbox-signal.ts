import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'

/**
 * Store operations whose transaction can enqueue workspace effect outbox entries (ADR 0052). The RPC reply arrives only
 * after the worker committed, so signalling after it returns is the post-commit notification. A new producer in the
 * store must be added here; `tests/workspace-outbox-signal.test.ts` fails until it is.
 *
 * `acquireOwnerEpoch` also writes outbox rows, but only the supervisor calls it, and the execution owner built for the
 * new epoch drains the outbox once at startup.
 */
export const OUTBOX_WRITES = [
  'settleDelegation',
  'failDispatch',
  'releaseGitInitialization',
] as const satisfies ReadonlyArray<keyof WorkspaceStore['Service']>

const outboxWrites: ReadonlySet<string> = new Set(OUTBOX_WRITES)

/** Wakes the outbox dispatcher after every successful outbox-writing store call. Callers never signal themselves. */
export function withOutboxSignal(
  store: WorkspaceStore['Service'],
  signal: Effect.Effect<void>,
): WorkspaceStore['Service'] {
  return new Proxy(store, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key)
      if (typeof key !== 'string' || typeof value !== 'function' || !outboxWrites.has(key)) return value
      const operation = value as (...args: Array<unknown>) => Effect.Effect<unknown, unknown>
      return (...args: Array<unknown>) =>
        operation.apply(target, args).pipe(Effect.onExit(exit => (Exit.isSuccess(exit) ? signal : Effect.void)))
    },
  })
}
