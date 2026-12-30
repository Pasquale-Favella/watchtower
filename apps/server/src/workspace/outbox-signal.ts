import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'

/**
 * A new producer in the store must be added here. The reply arrives after the commit, so signalling
 * on return is safe. `acquireOwnerEpoch` is left out: the owner of the new epoch drains the outbox
 * at startup (ADR 0052).
 */
export const OUTBOX_WRITES = [
  'settleDelegation',
  'failDispatch',
  'releaseGitInitialization',
  'approveDirectorProposal',
] as const satisfies ReadonlyArray<keyof WorkspaceStore['Service']>

const outboxWrites: ReadonlySet<string> = new Set(OUTBOX_WRITES)

/** Callers never signal themselves. */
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
