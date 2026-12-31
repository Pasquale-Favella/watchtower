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
  'claimSchedule',
  'startAutomation',
] as const satisfies ReadonlyArray<keyof WorkspaceStore['Service']>

/** Writes that can change when a schedule is due. */
export const SCHEDULE_WRITES = [
  'saveDirectorSettings',
  'saveAutomation',
  'deleteAutomation',
] as const satisfies ReadonlyArray<keyof WorkspaceStore['Service']>

/** Callers never signal themselves. */
export function withWriteSignal(
  store: WorkspaceStore['Service'],
  writes: ReadonlyArray<string>,
  signal: Effect.Effect<void>,
  when: (...args: ReadonlyArray<unknown>) => boolean = () => true,
): WorkspaceStore['Service'] {
  return new Proxy(store, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key)
      if (typeof key !== 'string' || typeof value !== 'function' || !writes.includes(key)) return value
      const operation = value as (...args: Array<unknown>) => Effect.Effect<unknown, unknown>
      return (...args: Array<unknown>) =>
        operation
          .apply(target, args)
          .pipe(Effect.onExit(exit => (Exit.isSuccess(exit) && when(...args) ? signal : Effect.void)))
    },
  })
}
