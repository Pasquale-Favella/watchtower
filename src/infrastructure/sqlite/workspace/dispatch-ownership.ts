import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import { decodeRun, decodeWorkerEpoch } from '@/infrastructure/sqlite/workspace/execution-records.js'
import { decodeJson, safeError, type WorkspaceStoreContext } from '@/infrastructure/sqlite/workspace/store-support.js'
import { projectIdSchema, workspaceCheckoutSchema } from '@/shared/schemas/workspace.js'

export function makeDispatchOwnership(ctx: WorkspaceStoreContext) {
  const { sql } = ctx

  const loadOwnedDispatch = (runId: string, ownerEpoch: number, requireSession = false) =>
    Effect.gen(function* () {
      yield* decodeWorkerEpoch(ownerEpoch)
      const rows = yield* sql`
        SELECT i.*, r.task_id AS run_task_id, r.session_id AS run_session_id,
          r.checkout_id AS run_checkout_id, r.generation AS run_generation, r.payload AS run_payload,
          t.project_id AS task_project_id, c.project_id AS checkout_project_id, c.payload AS checkout_payload,
          s.task_id AS session_task_id, s.conversation_id AS session_conversation_id,
          s.checkout_id AS session_checkout_id, s.generation AS session_generation,
          s.driver_id AS session_driver_id, s.connection_id AS session_connection_id,
          s.native_session_id AS session_native_session_id
        FROM workspace_dispatch_intent i
        JOIN workspace_agent_run r ON r.id = i.run_id
        JOIN workspace_task t ON t.id = r.task_id
        JOIN workspace_checkout c ON c.id = r.checkout_id
        LEFT JOIN workspace_agent_session s ON s.id = r.session_id
        WHERE i.run_id = ${runId}
      `
      if (!rows[0]) return yield* Effect.fail(safeError('not-found', 'Dispatch intent does not exist'))
      const row = rows[0] as Record<string, unknown>
      const retired = yield* sql`SELECT retired_epoch FROM workspace_worker_epoch WHERE singleton = 1`
      if (ownerEpoch <= Number(retired[0]?.retired_epoch ?? 0) || Number(row.owner_epoch) !== ownerEpoch)
        return yield* Effect.fail(safeError('stale-epoch', 'Operation does not belong to the current worker epoch'))

      const run = yield* decodeRun(String(row.run_payload))
      if (
        run.id !== runId ||
        row.task_id !== row.run_task_id ||
        row.checkout_id !== row.run_checkout_id ||
        Number(row.generation) !== Number(row.run_generation) ||
        run.generation !== Number(row.generation) ||
        row.task_project_id !== row.checkout_project_id
      ) {
        return yield* Effect.fail(safeError('membership-conflict', 'Run, Task and checkout membership is inconsistent'))
      }
      const projectId = yield* Schema.decodeUnknownEffect(projectIdSchema)(row.task_project_id).pipe(
        Effect.mapError(() => safeError('invalid-data', 'Stored project identity failed validation')),
      )
      const checkout = yield* decodeJson(workspaceCheckoutSchema)(String(row.checkout_payload))
      if (checkout.id !== row.checkout_id || checkout.projectId !== projectId)
        return yield* Effect.fail(safeError('membership-conflict', 'Stored checkout payload has different membership'))

      if (
        requireSession &&
        (!run.sessionId ||
          row.run_session_id !== run.sessionId ||
          row.session_task_id !== row.task_id ||
          row.session_conversation_id !== row.conversation_id ||
          row.session_checkout_id !== row.checkout_id ||
          Number(row.session_generation) !== Number(row.generation) ||
          row.session_driver_id !== row.driver_id ||
          row.session_connection_id !== row.connection_id ||
          row.session_native_session_id !== row.native_session_id)
      ) {
        return yield* Effect.fail(safeError('membership-conflict', 'Agent Session does not match the current Run'))
      }
      return { row, run, checkout }
    })

  return { loadOwnedDispatch }
}

export type DispatchOwnership = ReturnType<typeof makeDispatchOwnership>
