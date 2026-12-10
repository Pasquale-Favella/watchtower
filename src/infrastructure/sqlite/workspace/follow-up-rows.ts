import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { SCRATCH_ROOT_CHECKOUT_ID } from '@/core/domain/workspace/scratch-ids.js'
import {
  decodeInput,
  orInvalidData,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import { workspaceCheckoutIdSchema } from '@/shared/schemas/workspace.js'
import {
  type BeginRunCommand,
  enqueueFollowUpCommandSchema,
  queuedFollowUpSchema,
} from '@/shared/schemas/workspace-store.js'

/** A `workspace_follow_up_queue` row as selected by `SELECT position, payload, held`. */
export const queuedFollowUpRow = Schema.Struct({
  position: Schema.Number,
  payload: Schema.fromJsonString(enqueueFollowUpCommandSchema),
  held: Schema.BooleanFromBit,
})
export type QueuedFollowUpRow = typeof queuedFollowUpRow.Type

const scratchBindingRow = Schema.Struct({ checkoutId: Schema.NullOr(workspaceCheckoutIdSchema) })

// Callers not on SqlSchema yet hand over raw rows; a row that fails decodes like any stored payload.
const decodeQueuedFollowUpRow = decodeInput(queuedFollowUpRow, 'Stored workspace data failed validation')
const decodeQueuedFollowUpValue = Schema.decodeEffect(queuedFollowUpSchema)

export function makeFollowUpRows(ctx: WorkspaceStoreContext) {
  const { sql } = ctx

  const findScratchBinding = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: scratchBindingRow,
    execute: conversationId => sql`
      SELECT COALESCE(
        json_extract(c.payload, '$.inheritedCheckoutId'),
        (SELECT json_extract(d.payload, '$.checkoutId') FROM workspace_delegation d
          WHERE d.child_conversation_id = c.id AND d.child_task_id = t.id),
        (SELECT w.id FROM workspace_checkout w WHERE w.project_id = t.project_id
          AND json_extract(w.payload, '$.scratchConversationId') = c.id
          AND json_extract(w.payload, '$.archivedAt') IS NULL LIMIT 1)
      ) AS "checkoutId"
      FROM workspace_conversation c
      JOIN workspace_task t ON t.id = c.task_id
      JOIN workspace_project p ON p.id = t.project_id
      WHERE json_extract(p.payload, '$.isScratch') = 1 AND c.id = ${conversationId}
    `,
  })

  // A failed decode stays unmapped, as before: guard reports it as database-unavailable.
  const readScratchBinding = Effect.fnUntraced(function* (conversationId: BeginRunCommand['conversationId']) {
    const binding = yield* findScratchBinding(conversationId)
    return Option.isSome(binding) ? binding.value.checkoutId : null
  })

  /** Resolves a queued follow-up from its decoded row, binding a scratch-root checkout to its Conversation. */
  const queuedFollowUpFromRow = Effect.fnUntraced(function* (row: QueuedFollowUpRow) {
    const command = row.payload
    const checkoutId =
      command.checkoutId === SCRATCH_ROOT_CHECKOUT_ID
        ? ((yield* readScratchBinding(command.conversationId)) ?? command.checkoutId)
        : command.checkoutId
    return yield* decodeQueuedFollowUpValue({
      ...command,
      checkoutId,
      position: row.position,
      held: row.held,
    }).pipe(orInvalidData('Stored follow-up failed validation'))
  })

  const decodeQueuedFollowUp = Effect.fnUntraced(function* (row: Record<string, unknown>) {
    return yield* queuedFollowUpFromRow(yield* decodeQueuedFollowUpRow(row))
  })

  return { readScratchBinding, queuedFollowUpFromRow, decodeQueuedFollowUp }
}

export type FollowUpRows = ReturnType<typeof makeFollowUpRows>
