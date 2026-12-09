import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import { encode, safeError, type WorkspaceStoreContext } from '@/infrastructure/sqlite/workspace/store-support.js'
import type { AgentRun } from '@/shared/schemas/execution.js'
import { agentRunIdSchema, type Task } from '@/shared/schemas/workspace.js'
import { coachChatSchema } from '@/shared/schemas/workspace-store.js'

export function makeCoachChats(ctx: WorkspaceStoreContext) {
  const { sql, guard } = ctx

  const getCoachChat: WorkspaceStore['Service']['getCoachChat'] = () =>
    guard(
      Effect.gen(function* () {
        const rows = yield* sql`
          SELECT t.id AS "taskId", c.id AS "conversationId"
          FROM workspace_task t
          JOIN workspace_project p ON p.id = t.project_id
          JOIN workspace_conversation c ON c.task_id = t.id
          WHERE json_type(CASE WHEN json_valid(p.payload) THEN p.payload END, '$.isCoach') = 'true'
            AND t.side_chat = 0
          ORDER BY t.rowid, c.rowid
          LIMIT 1
        `
        if (!rows[0]) return null
        return yield* Schema.decodeUnknownEffect(coachChatSchema)(rows[0]).pipe(
          Effect.mapError(() => safeError('invalid-data', 'Coach chat identity is invalid')),
        )
      }),
    )

  const findCoachChatTasks = Effect.fnUntraced(function* (taskId: Task['id']) {
    const matches = yield* sql`
      SELECT t.project_id, t.side_chat, json_type(p.payload, '$.isCoach') AS coach
      FROM workspace_task t JOIN workspace_project p ON p.id = t.project_id
      WHERE t.id = ${taskId}
    `
    const target = matches[0]
    if (!target) return []
    if (target.coach !== 'true') return yield* safeError('membership-conflict', 'Task does not belong to Coach')
    const tasks = yield* sql`
      WITH RECURSIVE chat_tasks(id) AS (
        SELECT id FROM workspace_task
        WHERE id = ${taskId}
          OR (project_id = ${target.project_id} AND side_chat = 1 AND ${target.side_chat} = 0)
        UNION
        SELECT child.id FROM chat_tasks parent
        JOIN workspace_delegation d ON d.parent_task_id = parent.id
        JOIN workspace_task child ON child.id = d.child_task_id AND child.project_id = ${target.project_id}
      )
      SELECT id FROM chat_tasks
    `
    return tasks.map(row => String(row.id))
  })

  const assertCoachDependencies = Effect.fnUntraced(function* (taskIds: ReadonlyArray<string>) {
    if (taskIds.length === 0) return
    const conflicts = yield* sql`
      WITH coach_tasks(id) AS (SELECT value FROM json_each(${encode(taskIds)})),
      dependencies(task_ids, checkout_id) AS (
        SELECT json_array(d.parent_task_id, d.child_task_id, parent.task_id, child.task_id, r.task_id,
            child_run.task_id), json_extract(d.payload, '$.checkoutId')
        FROM workspace_delegation d
        JOIN workspace_conversation parent ON parent.id = d.parent_conversation_id
        JOIN workspace_conversation child ON child.id = d.child_conversation_id
        JOIN workspace_agent_run r ON r.id = d.parent_run_id
        LEFT JOIN workspace_agent_run child_run ON child_run.id = json_extract(d.payload, '$.childRunId')
        UNION ALL
        SELECT json_array(parent.task_id, json_extract(b.payload, '$.parentTaskId'),
            json_extract(b.payload, '$.sideTaskId'), parent_payload.task_id, side.task_id,
            source.task_id, consumed.task_id, consumed_payload.task_id), NULL
        FROM workspace_side_chat_bring_back b
        JOIN workspace_conversation parent ON parent.id = b.parent_conversation_id
        LEFT JOIN workspace_conversation parent_payload ON parent_payload.id = json_extract(b.payload, '$.parentConversationId')
        LEFT JOIN workspace_conversation side ON side.id = json_extract(b.payload, '$.sideConversationId')
        LEFT JOIN workspace_agent_run source ON source.id = json_extract(b.payload, '$.sourceRunId')
        LEFT JOIN workspace_agent_run consumed ON consumed.id = b.consumed_run_id
        LEFT JOIN workspace_agent_run consumed_payload ON consumed_payload.id = json_extract(b.payload, '$.consumedRunId')
        UNION ALL
        SELECT json_array(r.task_id, c.task_id, d.parent_task_id, d.child_task_id), NULL
        FROM workspace_message m
        JOIN workspace_agent_run r ON r.id = m.run_id
        JOIN workspace_conversation c ON c.id = m.conversation_id
        LEFT JOIN workspace_delegation d ON d.id = m.delegation_id
        UNION ALL
        SELECT json_array(q.task_id, c.task_id), NULL
        FROM workspace_follow_up_queue q JOIN workspace_conversation c ON c.id = q.conversation_id
        UNION ALL
        SELECT json_array(i.task_id, r.task_id, c.task_id), i.checkout_id
        FROM workspace_dispatch_intent i
        JOIN workspace_agent_run r ON r.id = i.run_id
        LEFT JOIN workspace_conversation c ON c.id = i.conversation_id
        UNION ALL
        SELECT json_array(s.task_id, c.task_id), s.checkout_id
        FROM workspace_agent_session s JOIN workspace_conversation c ON c.id = s.conversation_id
        UNION ALL
        SELECT json_array(r.task_id, s.task_id), r.checkout_id
        FROM workspace_agent_run r LEFT JOIN workspace_agent_session s ON s.id = r.session_id
        UNION ALL
        SELECT json_array(e.task_id, r.task_id), NULL
        FROM workspace_execution_event e JOIN workspace_agent_run r ON r.id = e.run_id
        WHERE e.task_id <> r.task_id
        UNION ALL
        SELECT json_array(e.task_id, r.task_id), NULL
        FROM workspace_driver_event_identity i
        JOIN workspace_execution_event e ON e.sequence = i.sequence
        JOIN workspace_agent_run r ON r.id = i.run_id
        WHERE e.task_id <> r.task_id
        UNION ALL
        SELECT json_array(e.task_id, source.task_id), NULL
        FROM workspace_execution_event e
        JOIN workspace_agent_run source ON source.id = CASE
          WHEN e.kind IN ('contextHandoff', 'sideChatBringBack') THEN json_extract(e.payload, '$.sourceRunId')
        END
        WHERE e.task_id <> source.task_id
      )
      SELECT 1 FROM dependencies d
      JOIN json_each(d.task_ids) AS member
      JOIN workspace_task coach ON coach.id = member.value
      LEFT JOIN workspace_checkout checkout ON checkout.id = d.checkout_id
      WHERE coach.id IN (SELECT id FROM coach_tasks)
        AND (checkout.project_id <> coach.project_id OR EXISTS (
          SELECT 1 FROM json_each(d.task_ids) AS related
          JOIN workspace_task other ON other.id = related.value
          WHERE other.project_id <> coach.project_id
        ))
      LIMIT 1
    `
    if (conflicts.length > 0)
      return yield* safeError('membership-conflict', 'Coach chat has dependencies outside its Project')
  })

  const liveCoachRuns = Effect.fnUntraced(function* (taskIds: ReadonlyArray<string>) {
    const active: AgentRun['id'][] = []
    for (const taskId of taskIds) {
      const rows = yield* sql`
        SELECT id FROM workspace_agent_run
        WHERE task_id = ${taskId} AND status IN ('queued', 'starting', 'running', 'awaitingInput', 'interruptRequested')
      `
      for (const row of rows) active.push(yield* Schema.decodeUnknownEffect(agentRunIdSchema)(row.id))
    }
    return active
  })

  const deleteCoachTask = Effect.fnUntraced(function* (taskId: string) {
    const runs = sql`SELECT id FROM workspace_agent_run WHERE task_id = ${taskId}`
    const conversations = sql`SELECT id FROM workspace_conversation WHERE task_id = ${taskId}`
    const delegations = sql`SELECT id FROM workspace_delegation WHERE parent_task_id = ${taskId} OR child_task_id = ${taskId}`
    // Receipts can outlive their queue entries and must not replay deleted identities.
    yield* sql`
      WITH receipts AS (
        SELECT command_id,
          CASE WHEN json_valid(payload) THEN payload END AS payload,
          CASE WHEN json_valid(promotion_payload) THEN promotion_payload END AS promotion_payload
        FROM workspace_command_receipt
      )
      DELETE FROM workspace_command_receipt
      WHERE command_id IN (
        SELECT command_id FROM receipts
        WHERE json_extract(payload, '$.taskId') = ${taskId}
          OR json_extract(payload, '$.conversationId') IN (${conversations})
          OR json_extract(payload, '$.runId') IN (${runs})
          OR json_extract(promotion_payload, '$.receipt.runId') IN (${runs})
          OR json_extract(payload, '$.delegationId') IN (${delegations})
      )
    `
    yield* sql`
      DELETE FROM workspace_side_chat_bring_back
      WHERE parent_conversation_id IN (${conversations}) OR consumed_run_id IN (${runs})
        OR json_extract(payload, '$.parentTaskId') = ${taskId}
        OR json_extract(payload, '$.parentConversationId') IN (${conversations})
        OR json_extract(payload, '$.sideTaskId') = ${taskId}
        OR json_extract(payload, '$.sideConversationId') IN (${conversations})
        OR json_extract(payload, '$.sourceRunId') IN (${runs})
        OR json_extract(payload, '$.consumedRunId') IN (${runs})
    `
    yield* sql`DELETE FROM workspace_delegation WHERE id IN (${delegations})`
    yield* sql`DELETE FROM workspace_driver_event_identity WHERE run_id IN (${runs})`
    yield* sql`DELETE FROM workspace_driver_request_state WHERE run_id IN (${runs})`
    yield* sql`DELETE FROM workspace_request_response_intent WHERE run_id IN (${runs})`
    yield* sql`DELETE FROM workspace_steer_intent WHERE run_id IN (${runs})`
    yield* sql`DELETE FROM workspace_message WHERE run_id IN (${runs}) OR conversation_id IN (${conversations})`
    yield* sql`DELETE FROM workspace_follow_up_queue WHERE task_id = ${taskId}`
    yield* sql`DELETE FROM workspace_dispatch_intent WHERE task_id = ${taskId}`
    yield* sql`DELETE FROM workspace_execution_event WHERE task_id = ${taskId}`
    yield* sql`DELETE FROM workspace_agent_run WHERE task_id = ${taskId}`
    yield* sql`DELETE FROM workspace_agent_session WHERE task_id = ${taskId}`
    yield* sql`DELETE FROM workspace_conversation WHERE task_id = ${taskId}`
    yield* sql`DELETE FROM workspace_task WHERE id = ${taskId}`
  })

  const listActiveCoachRuns: WorkspaceStore['Service']['listActiveCoachRuns'] = taskId =>
    guard(sql.withTransaction(Effect.flatMap(findCoachChatTasks(taskId), liveCoachRuns)))

  const purgeCoachChat: WorkspaceStore['Service']['purgeCoachChat'] = taskId =>
    guard(
      sql.withTransaction(
        Effect.gen(function* () {
          const tasks = yield* findCoachChatTasks(taskId)
          yield* assertCoachDependencies(tasks)
          for (const id of tasks) {
            const blocking = yield* sql`
              SELECT 1 FROM workspace_agent_run r
              LEFT JOIN workspace_dispatch_intent i ON i.run_id = r.id
              WHERE r.task_id = ${id}
                AND (r.status IN ('queued', 'starting', 'running', 'awaitingInput', 'interruptRequested')
                  OR (r.status IN ('uncertain', 'recoveryRequired') AND i.state NOT IN ('settled', 'failed')))
              LIMIT 1
            `
            if (blocking.length > 0)
              return yield* safeError('admission-conflict', 'Wait for the Coach Run to stop before discarding the chat')
          }
          for (const id of tasks) yield* deleteCoachTask(id)
        }),
      ),
    )

  const sweepCoachChats: WorkspaceStore['Service']['sweepCoachChats'] = () =>
    guard(
      sql.withTransaction(
        Effect.gen(function* () {
          const tasks = yield* sql`
            SELECT t.id FROM workspace_task t JOIN workspace_project p ON p.id = t.project_id
            WHERE json_type(CASE WHEN json_valid(p.payload) THEN p.payload END, '$.isCoach') = 'true'
          `
          const taskIds = tasks.map(task => String(task.id))
          yield* assertCoachDependencies(taskIds)
          for (const id of taskIds) yield* deleteCoachTask(id)
        }),
      ),
    )

  return { getCoachChat, listActiveCoachRuns, purgeCoachChat, sweepCoachChats }
}

export type CoachChats = ReturnType<typeof makeCoachChats>
