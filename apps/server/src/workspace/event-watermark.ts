import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'

/**
 * These writes commit events before the driver publishes anything, so advance the watermark for the
 * renderer to see them.
 */
const WATERMARK_WRITES: ReadonlySet<string> = new Set(['promoteNextFollowUp', 'claimDispatch', 'failDispatch'])

export function withEventWatermark(
  store: WorkspaceStore['Service'],
  advance: Effect.Effect<void>,
): WorkspaceStore['Service'] {
  return new Proxy(store, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key)
      if (typeof key !== 'string' || typeof value !== 'function' || !WATERMARK_WRITES.has(key)) return value
      const operation = value as (...args: Array<unknown>) => Effect.Effect<unknown, unknown>
      return (...args: Array<unknown>) =>
        operation.apply(target, args).pipe(Effect.onExit(exit => (Exit.isSuccess(exit) ? advance : Effect.void)))
    },
  })
}
