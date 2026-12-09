import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import { SCRATCH_ROOT_CHECKOUT_ID } from '@/core/domain/workspace/scratch-ids.js'
import { decodeJson, safeError, type WorkspaceStoreContext } from '@/infrastructure/sqlite/workspace/store-support.js'
import { workspaceCheckoutIdSchema } from '@/shared/schemas/workspace.js'
import {
  type BeginRunCommand,
  enqueueFollowUpCommandSchema,
  queuedFollowUpSchema,
} from '@/shared/schemas/workspace-store.js'

export function makeFollowUpRows(ctx: WorkspaceStoreContext) {
  const { sql } = ctx

  const readScratchBinding = Effect.fnUntraced(function* (conversationId: BeginRunCommand['conversationId']) {
    const bindings = yield* sql`
      SELECT COALESCE(
        json_extract(c.payload, '$.inheritedCheckoutId'),
        (SELECT json_extract(d.payload, '$.checkoutId') FROM workspace_delegation d
          WHERE d.child_conversation_id = c.id AND d.child_task_id = t.id),
        (SELECT w.id FROM workspace_checkout w WHERE w.project_id = t.project_id
          AND json_extract(w.payload, '$.scratchConversationId') = c.id
          AND json_extract(w.payload, '$.archivedAt') IS NULL LIMIT 1)
      ) AS checkout_id
      FROM workspace_conversation c
      JOIN workspace_task t ON t.id = c.task_id
      JOIN workspace_project p ON p.id = t.project_id
      WHERE json_extract(p.payload, '$.isScratch') = 1 AND c.id = ${conversationId}
    `
    return bindings[0]?.checkout_id
      ? yield* Schema.decodeUnknownEffect(workspaceCheckoutIdSchema)(bindings[0].checkout_id)
      : null
  })

  const decodeQueuedFollowUp = Effect.fnUntraced(function* (row: Record<string, unknown>) {
    const command = yield* decodeJson(enqueueFollowUpCommandSchema)(String(row.payload))
    const checkoutId =
      command.checkoutId === SCRATCH_ROOT_CHECKOUT_ID
        ? ((yield* readScratchBinding(command.conversationId)) ?? command.checkoutId)
        : command.checkoutId
    return yield* Schema.decodeUnknownEffect(queuedFollowUpSchema)({
      ...command,
      checkoutId,
      position: Number(row.position),
      held: Number(row.held ?? 0) === 1,
    }).pipe(Effect.mapError(() => safeError('invalid-data', 'Stored follow-up failed validation')))
  })

  return { readScratchBinding, decodeQueuedFollowUp }
}

export type FollowUpRows = ReturnType<typeof makeFollowUpRows>
