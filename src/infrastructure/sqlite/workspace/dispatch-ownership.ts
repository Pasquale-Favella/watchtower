import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { decodeRun, decodeWorkerEpoch } from '@/infrastructure/sqlite/workspace/execution-records.js'
import {
  decodeJson,
  orInvalidData,
  safeError,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import { projectIdSchema, workspaceCheckoutSchema } from '@/shared/schemas/workspace.js'

const decodeProjectIdEffect = Schema.decodeEffect(projectIdSchema)

// Row schemas of this module's queries. Columns are aliased to camelCase in SQL so a row decodes straight into them.
// Payload columns stay JSON text: they are decoded after the ownership checks, in the order the checks run.
const ownedDispatchRow = Schema.Struct({
  taskId: Schema.String,
  provisionalSessionId: Schema.String,
  conversationId: Schema.String,
  driverId: Schema.String,
  connectionId: Schema.String,
  checkoutId: Schema.String,
  generation: Schema.Number,
  requestedNativeSessionId: Schema.NullOr(Schema.String),
  state: Schema.String,
  ownerEpoch: Schema.NullOr(Schema.Number),
  nativeSessionId: Schema.NullOr(Schema.String),
  nativeTurnId: Schema.NullOr(Schema.String),
  runTaskId: Schema.String,
  runSessionId: Schema.NullOr(Schema.String),
  runCheckoutId: Schema.String,
  runGeneration: Schema.Number,
  runPayload: Schema.String,
  taskProjectId: Schema.String,
  checkoutProjectId: Schema.String,
  checkoutPayload: Schema.String,
  sessionTaskId: Schema.NullOr(Schema.String),
  sessionConversationId: Schema.NullOr(Schema.String),
  sessionCheckoutId: Schema.NullOr(Schema.String),
  sessionGeneration: Schema.NullOr(Schema.Number),
  sessionDriverId: Schema.NullOr(Schema.String),
  sessionConnectionId: Schema.NullOr(Schema.String),
  sessionNativeSessionId: Schema.NullOr(Schema.String),
})
export type OwnedDispatchRow = typeof ownedDispatchRow.Type

const retiredEpochRow = Schema.Struct({ retiredEpoch: Schema.Number })

export function makeDispatchOwnership(ctx: WorkspaceStoreContext) {
  const { sql } = ctx

  const findOwnedDispatch = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: ownedDispatchRow,
    execute: runId => sql`
      SELECT i.task_id AS "taskId", i.provisional_session_id AS "provisionalSessionId",
        i.conversation_id AS "conversationId", i.driver_id AS "driverId", i.connection_id AS "connectionId",
        i.checkout_id AS "checkoutId", i.generation, i.requested_native_session_id AS "requestedNativeSessionId",
        i.state, i.owner_epoch AS "ownerEpoch", i.native_session_id AS "nativeSessionId",
        i.native_turn_id AS "nativeTurnId",
        r.task_id AS "runTaskId", r.session_id AS "runSessionId",
        r.checkout_id AS "runCheckoutId", r.generation AS "runGeneration", r.payload AS "runPayload",
        t.project_id AS "taskProjectId", c.project_id AS "checkoutProjectId", c.payload AS "checkoutPayload",
        s.task_id AS "sessionTaskId", s.conversation_id AS "sessionConversationId",
        s.checkout_id AS "sessionCheckoutId", s.generation AS "sessionGeneration",
        s.driver_id AS "sessionDriverId", s.connection_id AS "sessionConnectionId",
        s.native_session_id AS "sessionNativeSessionId"
      FROM workspace_dispatch_intent i
      JOIN workspace_agent_run r ON r.id = i.run_id
      JOIN workspace_task t ON t.id = r.task_id
      JOIN workspace_checkout c ON c.id = r.checkout_id
      LEFT JOIN workspace_agent_session s ON s.id = r.session_id
      WHERE i.run_id = ${runId}
    `,
  })

  const findRetiredEpoch = SqlSchema.findOneOption({
    Request: Schema.Void,
    Result: retiredEpochRow,
    execute: () => sql`SELECT retired_epoch AS "retiredEpoch" FROM workspace_worker_epoch WHERE singleton = 1`,
  })

  /** The highest retired worker epoch, 0 before any worker retired. Shared with `dispatch.ts`. */
  const readRetiredEpoch = () =>
    findRetiredEpoch(undefined).pipe(Effect.map(Option.match({ onNone: () => 0, onSome: row => row.retiredEpoch })))

  const decodeProjectId = decodeProjectIdEffect

  const loadOwnedDispatch = (runId: string, ownerEpoch: number, requireSession = false) =>
    Effect.gen(function* () {
      yield* decodeWorkerEpoch(ownerEpoch)
      const owned = yield* findOwnedDispatch(runId)
      if (Option.isNone(owned)) return yield* Effect.fail(safeError('not-found', 'Dispatch intent does not exist'))
      const row = owned.value
      const retiredEpoch = yield* readRetiredEpoch()
      if (ownerEpoch <= retiredEpoch || row.ownerEpoch !== ownerEpoch)
        return yield* Effect.fail(safeError('stale-epoch', 'Operation does not belong to the current worker epoch'))

      const run = yield* decodeRun(row.runPayload)
      if (
        run.id !== runId ||
        row.taskId !== row.runTaskId ||
        row.checkoutId !== row.runCheckoutId ||
        row.generation !== row.runGeneration ||
        run.generation !== row.generation ||
        row.taskProjectId !== row.checkoutProjectId
      ) {
        return yield* Effect.fail(safeError('membership-conflict', 'Run, Task and checkout membership is inconsistent'))
      }
      const projectId = yield* decodeProjectId(row.taskProjectId).pipe(
        orInvalidData('Stored project identity failed validation'),
      )
      const checkout = yield* decodeJson(workspaceCheckoutSchema)(row.checkoutPayload)
      if (checkout.id !== row.checkoutId || checkout.projectId !== projectId)
        return yield* Effect.fail(safeError('membership-conflict', 'Stored checkout payload has different membership'))

      if (
        requireSession &&
        (!run.sessionId ||
          row.runSessionId !== run.sessionId ||
          row.sessionTaskId !== row.taskId ||
          row.sessionConversationId !== row.conversationId ||
          row.sessionCheckoutId !== row.checkoutId ||
          row.sessionGeneration !== row.generation ||
          row.sessionDriverId !== row.driverId ||
          row.sessionConnectionId !== row.connectionId ||
          row.sessionNativeSessionId !== row.nativeSessionId)
      ) {
        return yield* Effect.fail(safeError('membership-conflict', 'Agent Session does not match the current Run'))
      }
      return { row, run, checkout }
    })

  return { loadOwnedDispatch, readRetiredEpoch }
}

export type DispatchOwnership = ReturnType<typeof makeDispatchOwnership>
