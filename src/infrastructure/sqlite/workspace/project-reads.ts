import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import { decodeRun } from '@/infrastructure/sqlite/workspace/execution-records.js'
import type { FollowUpRows } from '@/infrastructure/sqlite/workspace/follow-up-rows.js'
import {
  appendEntityPageItem,
  boundedItems,
  decodeEntityPageOptions,
  summarize,
} from '@/infrastructure/sqlite/workspace/read-paging.js'
import {
  decodeJson,
  encode,
  safeError,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import type { AgentRun } from '@/shared/schemas/execution.js'
import {
  projectIdSchema,
  projectSchema,
  type Task,
  taskIdSchema,
  taskSchema,
  type WorkspaceCheckout,
  workspaceCheckoutSchema,
} from '@/shared/schemas/workspace.js'
import {
  requestResponseIntentSchema,
  steerIntentSchema,
  WORKSPACE_STORE_READ_BYTE_CAPACITY,
  workspaceCheckoutPageOptionsSchema,
  type WorkspaceConversationRead,
  workspaceConversationReadSchema,
  workspaceProjectDetailSchema,
  type WorkspaceProjectListItem,
  workspaceProjectReadPageSchema,
  type WorkspaceRunContext,
  workspaceRunContextSchema,
  workspaceTaskDetailSchema,
  workspaceTaskLatestRunSchema,
  workspaceTaskPageOptionsSchema,
  workspaceTaskReadPageSchema,
} from '@/shared/schemas/workspace-store.js'

export function makeProjectReads(ctx: WorkspaceStoreContext, deps: Pick<FollowUpRows, 'decodeQueuedFollowUp'>) {
  const { sql, guard } = ctx
  const { decodeQueuedFollowUp } = deps

  const listProjects: WorkspaceStore['Service']['listProjects'] = options =>
    guard(
      Effect.gen(function* () {
        const { afterId, limit } = yield* decodeEntityPageOptions(options)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const listed = sql`COALESCE(json_extract(CASE WHEN json_valid(payload) THEN payload END, '$.isCoach'), 0) = 0`
            const counts = yield* sql`SELECT COUNT(*) AS total FROM workspace_project WHERE ${listed}`
            const total = Number(counts[0]?.total ?? 0)
            const taskRuntimeRows = yield* sql`
              WITH ranked_runs AS (
                SELECT r.id, r.task_id, r.status,
                  ROW_NUMBER() OVER (
                    PARTITION BY r.task_id
                    ORDER BY CASE
                      WHEN r.status IN ('uncertain', 'recoveryRequired')
                        AND COALESCE(i.state, 'pending') NOT IN ('settled', 'failed') THEN 0
                      ELSE 1
                    END, r.submitted_at DESC, r.id DESC
                  ) AS runtime_rank
                FROM workspace_agent_run r
                LEFT JOIN workspace_dispatch_intent i ON i.run_id = r.id
                WHERE r.status IN ('uncertain', 'recoveryRequired', 'queued', 'starting', 'running', 'awaitingInput', 'interruptRequested')
                  AND (r.status NOT IN ('uncertain', 'recoveryRequired') OR (
                    COALESCE(i.state, 'pending') NOT IN ('settled', 'failed')
                  ))
              ), task_runtime AS (
                SELECT t.project_id, r.status,
                  CASE WHEN EXISTS (
                    SELECT 1
                    FROM workspace_driver_request_state s
                    JOIN workspace_agent_run pending_run ON pending_run.id = s.run_id
                    WHERE s.state = 'pending'
                      AND pending_run.task_id = t.id
                      AND pending_run.status IN ('uncertain', 'recoveryRequired', 'queued', 'starting', 'running', 'awaitingInput', 'interruptRequested')
                      AND NOT EXISTS (
                        SELECT 1 FROM workspace_dispatch_intent pending_intent
                        WHERE pending_intent.run_id = pending_run.id AND pending_intent.state IN ('settled', 'failed')
                      )
                      AND EXISTS (
                        SELECT 1
                        FROM workspace_execution_event e
                        WHERE e.run_id = s.run_id
                          AND e.kind = 'driverEvent'
                          AND json_extract(CASE WHEN json_valid(e.payload) THEN e.payload ELSE '{}' END, '$.event.kind') = 'requestPending'
                          AND json_extract(CASE WHEN json_valid(e.payload) THEN e.payload ELSE '{}' END, '$.event.request.requestId') = s.request_id
                      )
                  ) THEN 1 ELSE 0 END AS has_pending_request
                FROM workspace_task t
                LEFT JOIN ranked_runs r ON r.task_id = t.id AND r.runtime_rank = 1
                WHERE t.archived = 0
              )
              SELECT project_id,
                SUM(CASE WHEN status IN ('uncertain', 'recoveryRequired', 'awaitingInput') OR has_pending_request = 1 THEN 1 ELSE 0 END) AS attention_count,
                SUM(CASE WHEN status IN ('queued', 'starting', 'running', 'interruptRequested') AND has_pending_request = 0 THEN 1 ELSE 0 END) AS working_count
              FROM task_runtime
              GROUP BY project_id
            `
            const runtimeByProject = new Map(
              taskRuntimeRows.map(row => [
                String(row.project_id),
                { attentionCount: Number(row.attention_count ?? 0), workingCount: Number(row.working_count ?? 0) },
              ]),
            )
            const items: Array<WorkspaceProjectListItem> = []
            let cursor = afterId
            let hasMore = false
            for (let index = 0; index < limit; index += 1) {
              const rows =
                yield* sql`SELECT id, payload FROM workspace_project WHERE ${listed} AND id > ${cursor} ORDER BY id LIMIT 1`
              const row = rows[0]
              if (!row) break
              const project = summarize(
                yield* decodeJson(projectSchema)(String(row.payload)),
                'project',
                String(row.id),
              )
              if (project.id !== row.id)
                return yield* Effect.fail(safeError('invalid-data', 'Stored Project identity failed validation'))
              const item = {
                ...project,
                runtime: runtimeByProject.get(project.id) ?? { attentionCount: 0, workingCount: 0 },
              }
              if (!(yield* appendEntityPageItem(items, item, total, 'Project'))) {
                hasMore = true
                break
              }
              cursor = project.id
            }
            if (!hasMore) {
              const more =
                yield* sql`SELECT 1 AS found FROM workspace_project WHERE ${listed} AND id > ${cursor} LIMIT 1`
              hasMore = more.length > 0
            }
            return yield* Schema.decodeUnknownEffect(workspaceProjectReadPageSchema)({
              items,
              total,
              nextAfterId: hasMore ? cursor : null,
            }).pipe(Effect.mapError(() => safeError('invalid-data', 'Stored project page failed validation')))
          }),
        )
      }),
    )

  const getProject: WorkspaceStore['Service']['getProject'] = (projectId, options) =>
    guard(
      Effect.gen(function* () {
        const page = yield* Schema.decodeUnknownEffect(workspaceCheckoutPageOptionsSchema)(options ?? {}).pipe(
          Effect.map(value => ({ ...value, afterCheckoutId: value.afterCheckoutId ?? '', limit: value.limit ?? 20 })),
          Effect.mapError(() => safeError('invalid-data', 'Checkout cursor or page limit is invalid')),
        )
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const projectRows = yield* sql`SELECT id, payload FROM workspace_project WHERE id = ${projectId}`
            if (!projectRows[0]) return yield* Effect.fail(safeError('not-found', 'Project does not exist'))
            const project = summarize(
              yield* decodeJson(projectSchema)(String(projectRows[0].payload)),
              'project',
              String(projectRows[0].id),
              128 * 1024,
            )
            if (project.id !== projectRows[0].id)
              return yield* Effect.fail(safeError('invalid-data', 'Stored Project identity failed validation'))
            const mainRows =
              yield* sql`SELECT id, project_id, payload FROM workspace_checkout WHERE project_id = ${projectId} AND CASE WHEN json_valid(payload) THEN json_extract(payload, '$.kind') IN ('main', 'directory') AND json_extract(payload, '$.scratchConversationId') IS NULL ELSE 0 END LIMIT 2`
            if (mainRows.length !== 1)
              return yield* Effect.fail(safeError('invalid-data', 'Project must have exactly one main checkout'))
            const mainCheckout = summarize(
              yield* decodeJson(workspaceCheckoutSchema)(String(mainRows[0].payload)),
              'checkout',
              String(mainRows[0].id),
              128 * 1024,
            )
            if (
              mainCheckout.id !== mainRows[0].id ||
              mainCheckout.projectId !== projectId ||
              mainCheckout.projectId !== mainRows[0].project_id ||
              mainCheckout.kind !== (project.repositoryIdentity === undefined ? 'directory' : 'main')
            )
              return yield* Effect.fail(safeError('invalid-data', 'Stored main checkout membership failed validation'))
            const counts =
              yield* sql`SELECT COUNT(*) AS total FROM workspace_checkout WHERE project_id = ${projectId} AND id <> ${mainCheckout.id}`
            const totalOtherCheckouts = Number(counts[0]?.total ?? 0)
            const otherCheckouts: Array<WorkspaceCheckout> = []
            let checkoutCursor = page.afterCheckoutId
            let hasMore = false
            const singleCheckout = page.checkoutId || page.scratchConversationId
            for (let index = 0; index < (singleCheckout ? 1 : page.limit); index += 1) {
              const checkouts = page.checkoutId
                ? yield* sql`SELECT id, project_id, payload FROM workspace_checkout WHERE project_id = ${projectId} AND id <> ${mainCheckout.id} AND id = ${page.checkoutId}`
                : page.scratchConversationId
                  ? yield* sql`SELECT id, project_id, payload FROM workspace_checkout WHERE project_id = ${projectId} AND json_extract(payload, '$.scratchConversationId') = ${page.scratchConversationId} LIMIT 1`
                  : yield* sql`SELECT id, project_id, payload FROM workspace_checkout WHERE project_id = ${projectId} AND id <> ${mainCheckout.id} AND id > ${checkoutCursor} ORDER BY id LIMIT 1`
              const row = checkouts[0]
              if (!row) break
              const checkout = summarize(
                yield* decodeJson(workspaceCheckoutSchema)(String(row.payload)),
                'checkout',
                String(row.id),
              )
              if (checkout.id !== row.id || checkout.projectId !== projectId || checkout.projectId !== row.project_id)
                return yield* Effect.fail(safeError('invalid-data', 'Stored checkout membership failed validation'))
              const candidate = [...otherCheckouts, checkout]
              if (
                Buffer.byteLength(
                  JSON.stringify({
                    project,
                    mainCheckout,
                    otherCheckouts: candidate,
                    totalOtherCheckouts,
                    nextAfterCheckoutId: checkout.id,
                  }),
                  'utf8',
                ) > WORKSPACE_STORE_READ_BYTE_CAPACITY
              ) {
                if (otherCheckouts.length === 0)
                  return yield* Effect.fail(
                    safeError('invalid-data', 'Stored checkout exceeds the project detail byte limit'),
                  )
                hasMore = true
                break
              }
              otherCheckouts.push(checkout)
              checkoutCursor = checkout.id
            }
            if (!hasMore && !singleCheckout) {
              const more =
                yield* sql`SELECT 1 AS found FROM workspace_checkout WHERE project_id = ${projectId} AND id <> ${mainCheckout.id} AND id > ${checkoutCursor} LIMIT 1`
              hasMore = more.length > 0
            }
            return yield* Schema.decodeUnknownEffect(workspaceProjectDetailSchema)({
              project,
              mainCheckout,
              otherCheckouts,
              totalOtherCheckouts,
              nextAfterCheckoutId: hasMore ? checkoutCursor : null,
            }).pipe(Effect.mapError(() => safeError('invalid-data', 'Stored project detail failed validation')))
          }),
        )
      }),
    )

  const listTasks: WorkspaceStore['Service']['listTasks'] = (projectId, options) =>
    guard(
      Effect.gen(function* () {
        const { afterId, limit, includeArchived, includeDelegated } = yield* Schema.decodeUnknownEffect(
          workspaceTaskPageOptionsSchema,
        )(options ?? {}).pipe(
          Effect.map(value => ({
            afterId: value.afterId ?? '',
            limit: value.limit ?? 20,
            includeArchived: value.includeArchived ?? false,
            includeDelegated: value.includeDelegated ?? false,
          })),
          Effect.mapError(() => safeError('invalid-data', 'Workspace task cursor or limit is invalid')),
        )
        const includeArchivedFlag = includeArchived ? 1 : 0
        const includeDelegatedFlag = includeDelegated ? 1 : 0
        const delegatedFilter = sql`(${includeDelegatedFlag} = 1 OR NOT EXISTS (
          SELECT 1 FROM workspace_delegation d
          JOIN workspace_task parent ON parent.id = d.parent_task_id
          WHERE d.child_task_id = task.id
        ))`
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const projects = yield* sql`SELECT payload FROM workspace_project WHERE id = ${projectId}`
            if (!projects[0]) return yield* Effect.fail(safeError('not-found', 'Project does not exist'))
            const project = yield* decodeJson(projectSchema)(String(projects[0].payload))
            if (project.id !== projectId)
              return yield* Effect.fail(safeError('invalid-data', 'Stored Project identity failed validation'))
            if (project.isCoach) return { items: [], total: 0, nextAfterId: null }
            const counts = yield* sql`
              SELECT COUNT(*) AS total FROM workspace_task task
              WHERE task.project_id = ${projectId} AND (${includeArchivedFlag} = 1 OR task.archived = 0)
                AND ${delegatedFilter} AND task.side_chat = 0
            `
            const total = Number(counts[0]?.total ?? 0)
            const items: Array<Task> = []
            let cursor = afterId
            let cursorActivityAt: string | null = null
            if (cursor !== '') {
              const cursorRows = yield* sql`
                SELECT MAX(
                  COALESCE(json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END, '$.updatedAt'), ''),
                  COALESCE((SELECT MAX(e.occurred_at) FROM workspace_execution_event e WHERE e.task_id = workspace_task.id), '')
                ) AS activity_at
                FROM workspace_task
                WHERE id = ${cursor} AND project_id = ${projectId}
                  AND (${includeArchivedFlag} = 1 OR archived = 0) AND side_chat = 0
              `
              if (cursorRows[0]?.activity_at != null) cursorActivityAt = String(cursorRows[0].activity_at)
            }
            let hasMore = false
            const rows = yield* sql`
                WITH task_activity AS (
                  SELECT task.id, task.project_id, task.archived,
                    MAX(
                      COALESCE(json_extract(CASE WHEN json_valid(task.payload) THEN task.payload ELSE '{}' END, '$.updatedAt'), ''),
                      COALESCE((SELECT MAX(e.occurred_at) FROM workspace_execution_event e WHERE e.task_id = task.id), '')
                    ) AS activity_at
                  FROM workspace_task task
                  WHERE task.project_id = ${projectId}
                    AND (${includeArchivedFlag} = 1 OR task.archived = 0)
                    AND ${delegatedFilter}
                    AND task.side_chat = 0
                ), task_page AS (
                  SELECT t.id, t.activity_at
                  FROM task_activity t
                  WHERE t.project_id = ${projectId}
                    AND (${includeArchivedFlag} = 1 OR t.archived = 0)
                    AND (
                      (${cursorActivityAt} IS NULL AND t.id > ${cursor})
                      OR (${cursorActivityAt} IS NOT NULL AND (
                        t.activity_at < ${cursorActivityAt}
                        OR (t.activity_at = ${cursorActivityAt} AND t.id > ${cursor})
                      ))
                    )
                  ORDER BY t.activity_at DESC, t.id ASC
                  LIMIT ${limit + 1}
                )
                SELECT t.id, t.activity_at,
                  (
                    SELECT r.status
                    FROM workspace_agent_run r
                    LEFT JOIN workspace_dispatch_intent i ON i.run_id = r.id
                    WHERE r.task_id = t.id
                      AND r.status IN ('uncertain', 'recoveryRequired', 'queued', 'starting', 'running', 'awaitingInput', 'interruptRequested')
                      AND (r.status NOT IN ('uncertain', 'recoveryRequired') OR (
                        COALESCE(i.state, 'pending') NOT IN ('settled', 'failed')
                      ))
                    ORDER BY CASE
                      WHEN r.status IN ('uncertain', 'recoveryRequired') THEN 0
                      ELSE 1
                    END, r.submitted_at DESC, r.id DESC
                    LIMIT 1
                  ) AS runtime_run_status,
                  (
                    SELECT json_extract(CASE WHEN json_valid(e.payload) THEN e.payload ELSE '{}' END, '$.event.request.kind')
                    FROM workspace_driver_request_state s
                    JOIN workspace_execution_event e
                      ON e.run_id = s.run_id
                      AND e.kind = 'driverEvent'
                      AND json_extract(CASE WHEN json_valid(e.payload) THEN e.payload ELSE '{}' END, '$.event.kind') = 'requestPending'
                      AND json_extract(CASE WHEN json_valid(e.payload) THEN e.payload ELSE '{}' END, '$.event.request.requestId') = s.request_id
                    JOIN workspace_agent_run r ON r.id = s.run_id
                    LEFT JOIN workspace_dispatch_intent i2 ON i2.run_id = r.id
                    WHERE r.task_id = t.id
                      AND s.state = 'pending'
                      AND r.status IN ('uncertain', 'recoveryRequired', 'queued', 'starting', 'running', 'awaitingInput', 'interruptRequested')
                      AND (r.status NOT IN ('uncertain', 'recoveryRequired') OR (
                        COALESCE(i2.state, 'pending') NOT IN ('settled', 'failed')
                      ))
                    ORDER BY CASE
                      WHEN r.status IN ('uncertain', 'recoveryRequired') THEN 0
                      ELSE 1
                    END, r.submitted_at DESC, r.id DESC, e.sequence DESC
                    LIMIT 1
                  ) AS runtime_pending_request_kind,
                  (
                    SELECT json_object(
                      'runId', r.id,
                      'driverId', COALESCE(i.driver_id, s.driver_id),
                      'connectionId', COALESCE(i.connection_id, s.connection_id),
                      'modelId', i.model_id,
                      'branch', CASE WHEN json_valid(c.payload) THEN json_extract(c.payload, '$.branch') ELSE NULL END,
                      'activityAt', COALESCE((SELECT MAX(e.occurred_at) FROM workspace_execution_event e WHERE e.run_id = r.id), r.submitted_at)
                    )
                    FROM workspace_agent_run r
                    LEFT JOIN workspace_dispatch_intent i ON i.run_id = r.id
                    LEFT JOIN workspace_agent_session s ON s.id = r.session_id
                    LEFT JOIN workspace_checkout c ON c.id = r.checkout_id
                    WHERE r.task_id = t.id
                    ORDER BY CASE
                      WHEN r.status IN ('uncertain', 'recoveryRequired') AND COALESCE(i.state, 'pending') NOT IN ('settled', 'failed') THEN 0
                      WHEN r.status IN ('queued', 'starting', 'running', 'awaitingInput', 'interruptRequested') THEN 0
                      ELSE 1
                    END, CASE
                      WHEN r.status IN ('uncertain', 'recoveryRequired') AND COALESCE(i.state, 'pending') NOT IN ('settled', 'failed') THEN 0
                      ELSE 1
                    END, r.submitted_at DESC, r.id DESC
                    LIMIT 1
                  ) AS latest_run_metadata
                FROM task_page t
                ORDER BY t.activity_at DESC, t.id ASC
              `
            hasMore = rows.length > limit
            for (const row of rows.slice(0, limit)) {
              const taskRows = yield* sql`SELECT project_id, payload FROM workspace_task WHERE id = ${row.id}`
              const taskRow = taskRows[0]
              if (!taskRow)
                return yield* Effect.fail(safeError('invalid-data', 'Stored Task disappeared during page read'))
              const decodedTask = summarize(
                yield* decodeJson(taskSchema)(String(taskRow.payload)),
                'task',
                String(row.id),
              )
              const delegatedFromRows =
                yield* sql`SELECT id, parent_task_id, status FROM workspace_delegation WHERE child_task_id = ${row.id}`
              const delegatedChildRows = yield* sql`
                SELECT COUNT(*) AS total,
                  COUNT(*) FILTER (WHERE settled_at IS NULL) AS active,
                  COUNT(*) FILTER (WHERE settled_at IS NULL AND json_extract(payload, '$.pendingRequest') IS NOT NULL) AS attention,
                  COUNT(*) FILTER (WHERE settled_at IS NULL AND json_extract(payload, '$.pendingRequest.kind') = 'approval') AS approvals,
                  COUNT(*) FILTER (WHERE settled_at IS NULL AND json_extract(payload, '$.pendingRequest.kind') = 'question') AS questions
                FROM workspace_delegation WHERE parent_task_id = ${row.id}
              `
              const delegatedFrom = delegatedFromRows[0]
                ? {
                    delegationId: String(delegatedFromRows[0].id),
                    parentTaskId: String(delegatedFromRows[0].parent_task_id),
                    status: String(delegatedFromRows[0].status),
                  }
                : null
              const delegatedChildTotal = Number(delegatedChildRows[0]?.total ?? 0)
              const delegatedChildren =
                delegatedChildTotal === 0
                  ? null
                  : {
                      total: delegatedChildTotal,
                      active: Number(delegatedChildRows[0]?.active ?? 0),
                      attention: Number(delegatedChildRows[0]?.attention ?? 0),
                      approvals: Number(delegatedChildRows[0]?.approvals ?? 0),
                      questions: Number(delegatedChildRows[0]?.questions ?? 0),
                    }
              const task = {
                ...decodedTask,
                runtime: {
                  lastActivityAt: String(row.activity_at),
                  delegatedFrom,
                  delegatedChildren,
                  runStatus: row.runtime_run_status == null ? null : String(row.runtime_run_status),
                  pendingRequestKind:
                    row.runtime_pending_request_kind === 'approval' || row.runtime_pending_request_kind === 'question'
                      ? row.runtime_pending_request_kind
                      : null,
                  latestRun:
                    row.latest_run_metadata == null
                      ? null
                      : yield* decodeJson(workspaceTaskLatestRunSchema)(String(row.latest_run_metadata)),
                },
              }
              if (task.id !== row.id || task.projectId !== projectId || taskRow.project_id !== projectId)
                return yield* Effect.fail(safeError('invalid-data', 'Stored Task membership failed validation'))
              if (!(yield* appendEntityPageItem(items, task, total, 'Task'))) {
                hasMore = true
                break
              }
              cursor = task.id
              cursorActivityAt = String(row.activity_at)
            }
            return yield* Schema.decodeUnknownEffect(workspaceTaskReadPageSchema)({
              items,
              total,
              nextAfterId: hasMore ? cursor : null,
            }).pipe(Effect.mapError(() => safeError('invalid-data', 'Stored task page failed validation')))
          }),
        )
      }),
    )

  const readTaskDetail: WorkspaceStore['Service']['readTaskDetail'] = (taskId, options) =>
    guard(
      Effect.gen(function* () {
        const page = yield* decodeEntityPageOptions(options)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const rows = yield* sql`SELECT id, project_id, payload FROM workspace_task WHERE id = ${taskId}`
            const row = rows[0] as Record<string, unknown> | undefined
            if (!row) return yield* Effect.fail(safeError('not-found', 'Task does not exist'))
            const task = summarize(
              yield* decodeJson(taskSchema)(String(row.payload)),
              'task',
              String(row.id),
              128 * 1024,
            )
            if (task.id !== row.id || task.projectId !== row.project_id)
              return yield* Effect.fail(safeError('invalid-data', 'Stored Task membership failed validation'))
            const conversationCounts =
              yield* sql`SELECT COUNT(*) AS total FROM workspace_conversation WHERE task_id = ${taskId}`
            const totalConversations = Number(conversationCounts[0]?.total ?? 0)
            const conversations: Array<WorkspaceConversationRead> = []
            let conversationCursor = page.afterId
            let conversationsHaveMore = false
            for (let index = 0; index < page.limit; index += 1) {
              const conversationRows =
                yield* sql`SELECT id, task_id, payload FROM workspace_conversation WHERE task_id = ${taskId} AND id > ${conversationCursor} ORDER BY id LIMIT 1`
              const conversationRow = conversationRows[0]
              if (!conversationRow) break
              const conversation = summarize(
                yield* decodeJson(workspaceConversationReadSchema)(String(conversationRow.payload)),
                'conversation',
                String(conversationRow.id),
              )
              if (
                conversation.id !== conversationRow.id ||
                conversation.taskId !== taskId ||
                conversation.taskId !== conversationRow.task_id
              )
                return yield* Effect.fail(safeError('invalid-data', 'Stored Conversation membership failed validation'))
              const candidate = [...conversations, conversation]
              if (
                Buffer.byteLength(
                  JSON.stringify({
                    task,
                    conversations: candidate,
                    totalConversations,
                    nextAfterConversationId: conversation.id,
                  }),
                  'utf8',
                ) > WORKSPACE_STORE_READ_BYTE_CAPACITY
              ) {
                if (conversations.length === 0)
                  return yield* Effect.fail(
                    safeError('invalid-data', 'Stored Conversation exceeds the Task detail byte limit'),
                  )
                conversationsHaveMore = true
                break
              }
              conversations.push(conversation)
              conversationCursor = conversation.id
            }
            if (!conversationsHaveMore) {
              const more =
                yield* sql`SELECT 1 AS found FROM workspace_conversation WHERE task_id = ${taskId} AND id > ${conversationCursor} LIMIT 1`
              conversationsHaveMore = more.length > 0
            }
            const delegatedFromRows =
              yield* sql`SELECT id, parent_task_id, status FROM workspace_delegation WHERE child_task_id = ${taskId}`
            const delegatedFrom = delegatedFromRows[0]
              ? {
                  delegationId: String(delegatedFromRows[0].id),
                  parentTaskId: String(delegatedFromRows[0].parent_task_id),
                  status: String(delegatedFromRows[0].status),
                }
              : null
            return yield* Schema.decodeUnknownEffect(workspaceTaskDetailSchema)({
              task,
              conversations,
              totalConversations,
              nextAfterConversationId: conversationsHaveMore ? conversationCursor : null,
              delegatedFrom,
            }).pipe(Effect.mapError(() => safeError('invalid-data', 'Stored Task detail failed validation')))
          }),
        )
      }),
    )

  const readTaskSnapshot = (taskId: Parameters<WorkspaceStore['Service']['readTaskSnapshot']>[0], runLimit: number) =>
    guard(
      Effect.gen(function* () {
        if (!Number.isInteger(runLimit) || runLimit < 1 || runLimit > 500)
          return yield* Effect.fail(safeError('invalid-data', 'Snapshot page limit is invalid'))
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const rows = yield* sql`SELECT id, project_id, payload, side_chat FROM workspace_task WHERE id = ${taskId}`
            if (!rows[0]) return yield* Effect.fail(safeError('not-found', 'Task does not exist'))
            const taskRow = rows[0] as Record<string, unknown>
            const taskPayload = yield* decodeJson(
              Schema.Struct({
                id: taskIdSchema,
                projectId: projectIdSchema,
                title: Schema.String,
                status: Schema.String,
              }),
            )(String(taskRow.payload))
            const high =
              yield* sql`SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'workspace_execution_event'), 0) AS high`
            const runCountRows = yield* sql`SELECT COUNT(*) AS total FROM workspace_agent_run WHERE task_id = ${taskId}`
            const runRows = yield* sql`
              SELECT r.payload, i.run_id AS intent_run_id, i.conversation_id, i.checkout_id, i.driver_id, i.connection_id, i.model_id, i.mode_id, i.access_mode, json_extract(c.payload, '$.path') AS workspace_path
              FROM workspace_agent_run r
              LEFT JOIN workspace_dispatch_intent i ON i.run_id = r.id
              LEFT JOIN workspace_checkout c ON c.id = i.checkout_id
              WHERE r.task_id = ${taskId}
              ORDER BY CASE
                WHEN r.status IN ('uncertain', 'recoveryRequired') AND COALESCE(i.state, 'pending') NOT IN ('settled', 'failed') THEN 0
                WHEN r.status IN ('queued', 'starting', 'running', 'awaitingInput', 'interruptRequested') THEN 1
                ELSE 2
              END, r.submitted_at DESC, r.id DESC
              LIMIT ${runLimit}
            `
            const RUN_SNAPSHOT_BYTE_CAPACITY = 1024 * 1024
            const runs: AgentRun[] = []
            const runContexts: WorkspaceRunContext[] = []
            let runBytes = 0
            let runPayloadTruncated = false
            for (const row of runRows as Array<Record<string, unknown>>) {
              const decoded = yield* decodeRun(String(row.payload))
              const failureTruncated = typeof decoded.failure === 'string' && decoded.failure.length > 1024
              const run = failureTruncated ? { ...decoded, failure: decoded.failure?.slice(0, 1024) } : decoded
              const context =
                row.intent_run_id !== null
                  ? yield* Schema.decodeUnknownEffect(workspaceRunContextSchema)({
                      runId: run.id,
                      conversationId: row.conversation_id,
                      checkoutId: row.checkout_id,
                      driverId: row.driver_id,
                      connectionId: row.connection_id,
                      ...(row.model_id != null ? { modelId: row.model_id } : {}),
                      ...(row.mode_id != null ? { modeId: row.mode_id } : {}),
                      ...(row.workspace_path != null ? { workspacePath: row.workspace_path } : {}),
                      ...(row.access_mode != null ? { accessMode: row.access_mode } : {}),
                    }).pipe(Effect.mapError(() => safeError('invalid-data', 'Stored Run context failed validation')))
                  : undefined
              const bytes = Buffer.byteLength(encode([run, context ?? null]), 'utf8')
              if (runBytes + bytes > RUN_SNAPSHOT_BYTE_CAPACITY) {
                runPayloadTruncated = true
                break
              }
              runs.push(run)
              if (context) runContexts.push(context)
              runBytes += bytes
              runPayloadTruncated ||= failureTruncated
            }
            const totalRuns = Number(runCountRows[0]?.total ?? 0)
            const runCoverage = {
              total: totalRuns,
              returned: runs.length,
              truncated: totalRuns > runs.length || runPayloadTruncated,
            }
            const deliveryLimit = Math.min(runLimit, 50)
            const responseCounts =
              yield* sql`SELECT COUNT(*) AS total, COALESCE(SUM(i.state = 'pending'), 0) AS pending, COALESCE(SUM(i.state = 'uncertain'), 0) AS uncertain FROM workspace_request_response_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE r.task_id = ${taskId}`
            const responseRows =
              yield* sql`SELECT i.payload FROM workspace_request_response_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE r.task_id = ${taskId} ORDER BY CASE i.state WHEN 'pending' THEN 0 WHEN 'uncertain' THEN 1 ELSE 2 END, i.rowid DESC LIMIT ${deliveryLimit}`
            const responses = yield* Effect.forEach(responseRows, row =>
              decodeJson(requestResponseIntentSchema)(String(row.payload)),
            )
            // Full delivery bodies remain available through the cursor-paged history reads.
            const requestResponses = boundedItems(
              responses.map(intent => {
                if (Buffer.byteLength(encode(intent), 'utf8') <= 8192) return intent
                const { decision, ...preview } = intent
                return { ...preview, decisionKind: decision.kind, payloadTruncated: true }
              }),
              512 * 1024,
            )
            const steerCounts =
              yield* sql`SELECT COUNT(*) AS total, COALESCE(SUM(i.state = 'pending'), 0) AS pending, COALESCE(SUM(i.state = 'uncertain'), 0) AS uncertain FROM workspace_steer_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE r.task_id = ${taskId}`
            const steerRows =
              yield* sql`SELECT i.payload FROM workspace_steer_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE r.task_id = ${taskId} ORDER BY CASE i.state WHEN 'pending' THEN 0 WHEN 'uncertain' THEN 1 ELSE 2 END, i.rowid DESC LIMIT ${deliveryLimit}`
            const steers = yield* Effect.forEach(steerRows, row => decodeJson(steerIntentSchema)(String(row.payload)))
            const steerIntents = boundedItems(
              steers.map(intent => {
                if (Buffer.byteLength(encode(intent), 'utf8') <= 8192) return intent
                const { message, ...preview } = intent
                return { ...preview, messagePreview: message.slice(0, 512), payloadTruncated: true }
              }),
              512 * 1024,
            )
            const queueCounts =
              yield* sql`SELECT COUNT(*) AS total FROM workspace_follow_up_queue WHERE task_id = ${taskId}`
            const queuedRows =
              yield* sql`SELECT position, payload, held FROM workspace_follow_up_queue WHERE task_id = ${taskId} ORDER BY position LIMIT ${deliveryLimit}`
            const queue = yield* Effect.forEach(queuedRows, decodeQueuedFollowUp)
            const queuedFollowUps = boundedItems(
              queue.map(({ commandId, taskId, conversationId, issuedAt, position, prompt, held }) => ({
                commandId,
                taskId,
                conversationId,
                issuedAt,
                position,
                promptByteLength: Buffer.byteLength(prompt, 'utf8'),
                promptPreview: prompt.slice(0, 512),
                held: held ?? false,
              })),
              512 * 1024,
            )
            const requestResponseSummary = {
              total: Number(responseCounts[0]?.total ?? 0),
              pendingCount: Number(responseCounts[0]?.pending ?? 0),
              uncertainCount: Number(responseCounts[0]?.uncertain ?? 0),
              truncated:
                Number(responseCounts[0]?.total ?? 0) > requestResponses.length ||
                requestResponses.some(intent => 'payloadTruncated' in intent),
            }
            const steerIntentSummary = {
              total: Number(steerCounts[0]?.total ?? 0),
              pendingCount: Number(steerCounts[0]?.pending ?? 0),
              uncertainCount: Number(steerCounts[0]?.uncertain ?? 0),
              truncated:
                Number(steerCounts[0]?.total ?? 0) > steerIntents.length ||
                steerIntents.some(intent => 'payloadTruncated' in intent),
            }
            const queuedFollowUpSummary = {
              total: Number(queueCounts[0]?.total ?? 0),
              truncated: Number(queueCounts[0]?.total ?? 0) > queuedFollowUps.length,
            }
            return {
              task: { ...taskPayload, sideChat: Number(taskRow.side_chat) === 1 },
              runs,
              runContexts,
              runCoverage,
              requestResponses,
              steerIntents,
              queuedFollowUps,
              requestResponseSummary,
              steerIntentSummary,
              queuedFollowUpSummary,
              highWatermark: Number(high[0]?.high ?? 0),
            }
          }),
        )
      }),
    )

  return { listProjects, getProject, listTasks, readTaskDetail, readTaskSnapshot }
}

export type ProjectReads = ReturnType<typeof makeProjectReads>
