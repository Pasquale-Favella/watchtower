import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import type * as Effect from 'effect/Effect'

import { withWriteSignal } from './outbox-signal.js'

/**
 * These writes commit events before the driver publishes anything, so advance the watermark for the
 * renderer to see them.
 */
const WATERMARK_WRITES = ['promoteNextFollowUp', 'claimDispatch', 'failDispatch'] as const satisfies ReadonlyArray<
  keyof WorkspaceStore['Service']
>

export const withEventWatermark = (
  store: WorkspaceStore['Service'],
  advance: Effect.Effect<void>,
): WorkspaceStore['Service'] => withWriteSignal(store, WATERMARK_WRITES, advance)
