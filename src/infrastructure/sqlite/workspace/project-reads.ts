import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import { decodeRun } from '@/infrastructure/sqlite/workspace/execution-records.js'
import { type FollowUpRows, queuedFollowUpRow } from '@/infrastructure/sqlite/workspace/follow-up-rows.js'
import {
  appendEntityPageItem,
  boundedItems,
  decodeEntityPageOptions,
  summarize,
} from '@/infrastructure/sqlite/workspace/read-paging.js'
import {
  decodeInput,
  decodeJson,
  encode,
  payloadColumn,
  safeError,
  storedData,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import { OPENED_CHATS_LISTED_MAX } from '@/shared/schemas/chat-messages.js'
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

const decodeCheckoutPageOptions = decodeInput(
  workspaceCheckoutPageOptionsSchema,
  'Checkout cursor or page limit is invalid',
)
const decodeTaskPageOptions = decodeInput(workspaceTaskPageOptionsSchema, 'Workspace task cursor or limit is invalid')
// Snapshot run contexts are assembled from nullable intent columns and validated as a whole, as before.
const decodeRunContext = decodeInput(workspaceRunContextSchema, 'Stored Run context failed validation')

// An assembled page is checked against its port schema before it leaves the store. Its runtime fields come from
// mirror columns typed only as text, so the page is validated as untyped data, failing with a fixed message.
const decodeProjectReadPage = decodeInput(workspaceProjectReadPageSchema, 'Stored project page failed validation')
const decodeProjectDetail = decodeInput(workspaceProjectDetailSchema, 'Stored project detail failed validation')
const decodeTaskReadPage = decodeInput(workspaceTaskReadPageSchema, 'Stored task page failed validation')
const decodeTaskDetail = decodeInput(workspaceTaskDetailSchema, 'Stored Task detail failed validation')

// Row schemas of this module's queries. Columns are aliased to camelCase in SQL so a row decodes straight into them.
const totalRow = Schema.Struct({ total: Schema.Number })
const projectRuntimeRow = Schema.Struct({
  projectId: Schema.String,
  attentionCount: Schema.NullOr(Schema.Number),
  workingCount: Schema.NullOr(Schema.Number),
})
const projectRow = Schema.Struct({ id: Schema.String, payload: Schema.fromJsonString(projectSchema) })
const checkoutRow = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  payload: Schema.fromJsonString(workspaceCheckoutSchema),
})
// Main checkout candidates keep their payload as text: the count is checked before the one survivor is decoded.
const mainCheckoutCandidateRow = Schema.Struct({ id: Schema.String, projectId: Schema.String, payload: Schema.String })
const cursorActivityRow = Schema.Struct({ activityAt: Schema.NullOr(Schema.String) })
// One page row per Task. `json_extract` yields whatever the event holds, so the pending request kind is any scalar;
// the latest-Run metadata stays text and is decoded only for the rows the page keeps.
const taskPageRow = Schema.Struct({
  id: Schema.String,
  activityAt: Schema.String,
  runtimeRunStatus: Schema.NullOr(Schema.String),
  runtimePendingRequestKind: Schema.NullOr(Schema.Union([Schema.String, Schema.Number])),
  latestRunMetadata: Schema.NullOr(Schema.String),
})
const taskRow = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  payload: Schema.fromJsonString(taskSchema),
})
const delegatedFromRow = Schema.Struct({
  delegationId: Schema.String,
  parentTaskId: Schema.String,
  status: Schema.String,
})
const openedFromRow = Schema.Struct({
  taskId: Schema.String,
  conversationId: Schema.String,
  runId: Schema.String,
  depth: Schema.Number,
})
const openedChatRow = Schema.Struct({
  taskId: Schema.String,
  conversationId: Schema.String,
  runId: Schema.String,
  title: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
})
const delegatedChildrenRow = Schema.Struct({
  total: Schema.Number,
  active: Schema.Number,
  attention: Schema.Number,
  approvals: Schema.Number,
  questions: Schema.Number,
})
const conversationRow = Schema.Struct({
  id: Schema.String,
  taskId: Schema.String,
  payload: Schema.fromJsonString(workspaceConversationReadSchema),
})
const snapshotTaskRow = Schema.Struct({
  payload: Schema.fromJsonString(
    Schema.Struct({ id: taskIdSchema, projectId: projectIdSchema, title: Schema.String, status: Schema.String }),
  ),
  sideChat: Schema.BooleanFromBit,
})
const highWatermarkRow = Schema.Struct({ high: Schema.Number })
// Run payloads stay text: the snapshot stops at its byte budget, and rows past it are never decoded.
const snapshotRunRow = Schema.Struct({
  payload: Schema.String,
  intentRunId: Schema.NullOr(Schema.String),
  conversationId: Schema.NullOr(Schema.String),
  checkoutId: Schema.NullOr(Schema.String),
  driverId: Schema.NullOr(Schema.String),
  connectionId: Schema.NullOr(Schema.String),
  modelId: Schema.NullOr(Schema.String),
  modeId: Schema.NullOr(Schema.String),
  accessMode: Schema.NullOr(Schema.String),
  workspacePath: Schema.NullOr(Schema.Union([Schema.String, Schema.Number])),
})
const deliveryCountsRow = Schema.Struct({ total: Schema.Number, pending: Schema.Number, uncertain: Schema.Number })

const listedProject = (sql: WorkspaceStoreContext['sql']) =>
  sql`COALESCE(json_extract(CASE WHEN json_valid(payload) THEN payload END, '$.isCoach'), 0) = 0`

export function makeProjectReads(ctx: WorkspaceStoreContext, deps: Pick<FollowUpRows, 'queuedFollowUpFromRow'>) {
  const { sql, guard } = ctx
  const { queuedFollowUpFromRow } = deps

  const countListedProjects = SqlSchema.findOne({
    Request: Schema.Void,
    Result: totalRow,
    execute: () => sql`SELECT COUNT(*) AS total FROM workspace_project WHERE ${listedProject(sql)}`,
  })

  const findProjectRuntime = SqlSchema.findAll({
    Request: Schema.Void,
    Result: projectRuntimeRow,
    execute: () => sql`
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
      SELECT project_id AS "projectId",
        SUM(CASE WHEN status IN ('uncertain', 'recoveryRequired', 'awaitingInput') OR has_pending_request = 1 THEN 1 ELSE 0 END) AS "attentionCount",
        SUM(CASE WHEN status IN ('queued', 'starting', 'running', 'interruptRequested') AND has_pending_request = 0 THEN 1 ELSE 0 END) AS "workingCount"
      FROM task_runtime
      GROUP BY project_id
    `,
  })

  const findListedProjectAfter = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: projectRow,
    execute: cursor =>
      sql`SELECT id, payload FROM workspace_project WHERE ${listedProject(sql)} AND id > ${cursor} ORDER BY id LIMIT 1`,
  })

  const findProjectRow = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: projectRow,
    execute: projectId => sql`SELECT id, payload FROM workspace_project WHERE id = ${projectId}`,
  })

  const findProject = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: payloadColumn(projectSchema),
    execute: projectId => sql`SELECT payload FROM workspace_project WHERE id = ${projectId}`,
  })

  const findMainCheckoutCandidates = SqlSchema.findAll({
    Request: Schema.String,
    Result: mainCheckoutCandidateRow,
    execute: projectId =>
      sql`SELECT id, project_id AS "projectId", payload FROM workspace_checkout WHERE project_id = ${projectId} AND CASE WHEN json_valid(payload) THEN json_extract(payload, '$.kind') IN ('main', 'directory') AND json_extract(payload, '$.scratchConversationId') IS NULL ELSE 0 END LIMIT 2`,
  })

  const countOtherCheckouts = SqlSchema.findOne({
    Request: Schema.Struct({ projectId: Schema.String, mainCheckoutId: Schema.String }),
    Result: totalRow,
    execute: ({ projectId, mainCheckoutId }) =>
      sql`SELECT COUNT(*) AS total FROM workspace_checkout WHERE project_id = ${projectId} AND id <> ${mainCheckoutId}`,
  })

  const findOtherCheckoutById = SqlSchema.findOneOption({
    Request: Schema.Struct({ projectId: Schema.String, mainCheckoutId: Schema.String, checkoutId: Schema.String }),
    Result: checkoutRow,
    execute: ({ projectId, mainCheckoutId, checkoutId }) =>
      sql`SELECT id, project_id AS "projectId", payload FROM workspace_checkout WHERE project_id = ${projectId} AND id <> ${mainCheckoutId} AND id = ${checkoutId}`,
  })

  const findChatFolderCheckout = SqlSchema.findOneOption({
    Request: Schema.Struct({ projectId: Schema.String, scratchConversationId: Schema.String }),
    Result: checkoutRow,
    execute: ({ projectId, scratchConversationId }) =>
      sql`SELECT id, project_id AS "projectId", payload FROM workspace_checkout WHERE project_id = ${projectId} AND json_extract(payload, '$.scratchConversationId') = ${scratchConversationId} LIMIT 1`,
  })

  const taskPageFilter = Schema.Struct({
    projectId: Schema.String,
    includeArchived: Schema.BooleanFromBit,
    includeDelegated: Schema.BooleanFromBit,
  })
  // Requests are encoded before `execute`, so the include flags arrive as the 0/1 the filters compare against.
  const delegatedFilter = (includeDelegated: number) => sql`(${includeDelegated} = 1 OR NOT EXISTS (
    SELECT 1 FROM workspace_delegation d
    JOIN workspace_task parent ON parent.id = d.parent_task_id
    WHERE d.child_task_id = task.id
  ))`

  const countTasks = SqlSchema.findOne({
    Request: taskPageFilter,
    Result: totalRow,
    execute: ({ projectId, includeArchived, includeDelegated }) => sql`
      SELECT COUNT(*) AS total FROM workspace_task task
      WHERE task.project_id = ${projectId} AND (${includeArchived} = 1 OR task.archived = 0)
        AND ${delegatedFilter(includeDelegated)} AND task.side_chat = 0
    `,
  })

  const findCursorActivity = SqlSchema.findOne({
    Request: Schema.Struct({ projectId: Schema.String, includeArchived: Schema.BooleanFromBit, cursor: Schema.String }),
    Result: cursorActivityRow,
    execute: ({ projectId, includeArchived, cursor }) => sql`
      SELECT MAX(
        COALESCE(json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END, '$.updatedAt'), ''),
        COALESCE((SELECT MAX(e.occurred_at) FROM workspace_execution_event e WHERE e.task_id = workspace_task.id), '')
      ) AS "activityAt"
      FROM workspace_task
      WHERE id = ${cursor} AND project_id = ${projectId}
        AND (${includeArchived} = 1 OR archived = 0) AND side_chat = 0
    `,
  })

  const findTaskPage = SqlSchema.findAll({
    Request: Schema.Struct({
      ...taskPageFilter.fields,
      cursor: Schema.String,
      cursorActivityAt: Schema.NullOr(Schema.String),
      pageSize: Schema.Number,
    }),
    Result: taskPageRow,
    execute: ({ projectId, includeArchived, includeDelegated, cursor, cursorActivityAt, pageSize }) => sql`
      WITH task_activity AS (
        SELECT task.id, task.project_id, task.archived,
          MAX(
            COALESCE(json_extract(CASE WHEN json_valid(task.payload) THEN task.payload ELSE '{}' END, '$.updatedAt'), ''),
            COALESCE((SELECT MAX(e.occurred_at) FROM workspace_execution_event e WHERE e.task_id = task.id), '')
          ) AS activity_at
        FROM workspace_task task
        WHERE task.project_id = ${projectId}
          AND (${includeArchived} = 1 OR task.archived = 0)
          AND ${delegatedFilter(includeDelegated)}
          AND task.side_chat = 0
      ), task_page AS (
        SELECT t.id, t.activity_at
        FROM task_activity t
        WHERE t.project_id = ${projectId}
          AND (${includeArchived} = 1 OR t.archived = 0)
          AND (
            (${cursorActivityAt} IS NULL AND t.id > ${cursor})
            OR (${cursorActivityAt} IS NOT NULL AND (
              t.activity_at < ${cursorActivityAt}
              OR (t.activity_at = ${cursorActivityAt} AND t.id > ${cursor})
            ))
          )
        ORDER BY t.activity_at DESC, t.id ASC
        LIMIT ${pageSize}
      )
      SELECT t.id, t.activity_at AS "activityAt",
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
        ) AS "runtimeRunStatus",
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
        ) AS "runtimePendingRequestKind",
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
        ) AS "latestRunMetadata"
      FROM task_page t
      ORDER BY t.activity_at DESC, t.id ASC
    `,
  })

  const findTaskRow = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: taskRow,
    execute: taskId => sql`SELECT id, project_id AS "projectId", payload FROM workspace_task WHERE id = ${taskId}`,
  })

  const findDelegatedFrom = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: delegatedFromRow,
    execute: taskId =>
      sql`SELECT id AS "delegationId", parent_task_id AS "parentTaskId", status FROM workspace_delegation WHERE child_task_id = ${taskId}`,
  })

  const findOpenedFrom = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: openedFromRow,
    execute: taskId => sql`
      SELECT opener_task_id AS "taskId", opener_conversation_id AS "conversationId", opener_run_id AS "runId", depth
      FROM workspace_chat_opening WHERE opened_task_id = ${taskId}
    `,
  })

  const findOpenedChats = SqlSchema.findAll({
    Request: Schema.String,
    Result: openedChatRow,
    execute: taskId => sql`
      SELECT o.opened_task_id AS "taskId", o.opened_conversation_id AS "conversationId", o.opener_run_id AS "runId",
        json_extract(t.payload, '$.title') AS title, o.created_at AS "createdAt"
      FROM workspace_chat_opening o JOIN workspace_task t ON t.id = o.opened_task_id
      WHERE o.opener_task_id = ${taskId}
      ORDER BY o.created_at DESC, o.opened_task_id DESC
      LIMIT ${OPENED_CHATS_LISTED_MAX}
    `,
  })

  const countDelegatedChildren = SqlSchema.findOne({
    Request: Schema.String,
    Result: delegatedChildrenRow,
    execute: taskId => sql`
      SELECT COUNT(*) AS total,
        COUNT(*) FILTER (WHERE settled_at IS NULL) AS active,
        COUNT(*) FILTER (WHERE settled_at IS NULL AND json_extract(payload, '$.pendingRequest') IS NOT NULL) AS attention,
        COUNT(*) FILTER (WHERE settled_at IS NULL AND json_extract(payload, '$.pendingRequest.kind') = 'approval') AS approvals,
        COUNT(*) FILTER (WHERE settled_at IS NULL AND json_extract(payload, '$.pendingRequest.kind') = 'question') AS questions
      FROM workspace_delegation WHERE parent_task_id = ${taskId}
    `,
  })

  const countConversations = SqlSchema.findOne({
    Request: Schema.String,
    Result: totalRow,
    execute: taskId => sql`SELECT COUNT(*) AS total FROM workspace_conversation WHERE task_id = ${taskId}`,
  })

  const findConversationAfter = SqlSchema.findOneOption({
    Request: Schema.Struct({ taskId: Schema.String, cursor: Schema.String }),
    Result: conversationRow,
    execute: ({ taskId, cursor }) =>
      sql`SELECT id, task_id AS "taskId", payload FROM workspace_conversation WHERE task_id = ${taskId} AND id > ${cursor} ORDER BY id LIMIT 1`,
  })

  const findSnapshotTask = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: snapshotTaskRow,
    execute: taskId =>
      sql`SELECT id, project_id, payload, side_chat AS "sideChat" FROM workspace_task WHERE id = ${taskId}`,
  })

  const findHighWatermark = SqlSchema.findOne({
    Request: Schema.Void,
    Result: highWatermarkRow,
    execute: () =>
      sql`SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'workspace_execution_event'), 0) AS high`,
  })

  const countRuns = SqlSchema.findOne({
    Request: Schema.String,
    Result: totalRow,
    execute: taskId => sql`SELECT COUNT(*) AS total FROM workspace_agent_run WHERE task_id = ${taskId}`,
  })

  const findSnapshotRuns = SqlSchema.findAll({
    Request: Schema.Struct({ taskId: Schema.String, runLimit: Schema.Number }),
    Result: snapshotRunRow,
    execute: ({ taskId, runLimit }) => sql`
      SELECT r.payload, i.run_id AS "intentRunId", i.conversation_id AS "conversationId", i.checkout_id AS "checkoutId",
        i.driver_id AS "driverId", i.connection_id AS "connectionId", i.model_id AS "modelId", i.mode_id AS "modeId",
        i.access_mode AS "accessMode", json_extract(c.payload, '$.path') AS "workspacePath"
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
    `,
  })

  const deliveryPage = Schema.Struct({ taskId: Schema.String, limit: Schema.Number })

  const countResponses = SqlSchema.findOne({
    Request: Schema.String,
    Result: deliveryCountsRow,
    execute: taskId =>
      sql`SELECT COUNT(*) AS total, COALESCE(SUM(i.state = 'pending'), 0) AS pending, COALESCE(SUM(i.state = 'uncertain'), 0) AS uncertain FROM workspace_request_response_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE r.task_id = ${taskId}`,
  })

  const findResponses = SqlSchema.findAll({
    Request: deliveryPage,
    Result: payloadColumn(requestResponseIntentSchema),
    execute: ({ taskId, limit }) =>
      sql`SELECT i.payload FROM workspace_request_response_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE r.task_id = ${taskId} ORDER BY CASE i.state WHEN 'pending' THEN 0 WHEN 'uncertain' THEN 1 ELSE 2 END, i.rowid DESC LIMIT ${limit}`,
  })

  const countSteers = SqlSchema.findOne({
    Request: Schema.String,
    Result: deliveryCountsRow,
    execute: taskId =>
      sql`SELECT COUNT(*) AS total, COALESCE(SUM(i.state = 'pending'), 0) AS pending, COALESCE(SUM(i.state = 'uncertain'), 0) AS uncertain FROM workspace_steer_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE r.task_id = ${taskId}`,
  })

  const findSteers = SqlSchema.findAll({
    Request: deliveryPage,
    Result: payloadColumn(steerIntentSchema),
    execute: ({ taskId, limit }) =>
      sql`SELECT i.payload FROM workspace_steer_intent i JOIN workspace_agent_run r ON r.id = i.run_id WHERE r.task_id = ${taskId} ORDER BY CASE i.state WHEN 'pending' THEN 0 WHEN 'uncertain' THEN 1 ELSE 2 END, i.rowid DESC LIMIT ${limit}`,
  })

  const countQueuedFollowUps = SqlSchema.findOne({
    Request: Schema.String,
    Result: totalRow,
    execute: taskId => sql`SELECT COUNT(*) AS total FROM workspace_follow_up_queue WHERE task_id = ${taskId}`,
  })

  const findQueuedFollowUps = SqlSchema.findAll({
    Request: deliveryPage,
    Result: queuedFollowUpRow,
    execute: ({ taskId, limit }) =>
      sql`SELECT position, payload, held FROM workspace_follow_up_queue WHERE task_id = ${taskId} ORDER BY position LIMIT ${limit}`,
  })

  const findOtherCheckoutAfter = SqlSchema.findOneOption({
    Request: Schema.Struct({ projectId: Schema.String, mainCheckoutId: Schema.String, cursor: Schema.String }),
    Result: checkoutRow,
    execute: ({ projectId, mainCheckoutId, cursor }) =>
      sql`SELECT id, project_id AS "projectId", payload FROM workspace_checkout WHERE project_id = ${projectId} AND id <> ${mainCheckoutId} AND id > ${cursor} ORDER BY id LIMIT 1`,
  })

  const listProjects: WorkspaceStore['Service']['listProjects'] = options =>
    guard(
      Effect.gen(function* () {
        const { afterId, limit } = yield* decodeEntityPageOptions(options)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { total } = yield* countListedProjects(undefined)
            const taskRuntimeRows = yield* findProjectRuntime(undefined)
            const runtimeByProject = new Map(
              taskRuntimeRows.map(row => [
                row.projectId,
                { attentionCount: row.attentionCount ?? 0, workingCount: row.workingCount ?? 0 },
              ]),
            )
            const items: Array<WorkspaceProjectListItem> = []
            let cursor = afterId
            let hasMore = false
            for (let index = 0; index < limit; index += 1) {
              const listed = yield* findListedProjectAfter(cursor).pipe(storedData)
              if (Option.isNone(listed)) break
              const row = listed.value
              const project = summarize(row.payload, 'project', row.id)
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
                yield* sql`SELECT 1 AS found FROM workspace_project WHERE ${listedProject(sql)} AND id > ${cursor} LIMIT 1`
              hasMore = more.length > 0
            }
            return yield* decodeProjectReadPage({
              items,
              total,
              nextAfterId: hasMore ? cursor : null,
            })
          }),
        )
      }),
    )

  const getProject: WorkspaceStore['Service']['getProject'] = (projectId, options) =>
    guard(
      Effect.gen(function* () {
        const page = yield* decodeCheckoutPageOptions(options ?? {}).pipe(
          Effect.map(value => ({ ...value, afterCheckoutId: value.afterCheckoutId ?? '', limit: value.limit ?? 20 })),
        )
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const projectRow = yield* findProjectRow(projectId).pipe(storedData)
            if (Option.isNone(projectRow)) return yield* Effect.fail(safeError('not-found', 'Project does not exist'))
            const project = summarize(projectRow.value.payload, 'project', projectRow.value.id, 128 * 1024)
            if (project.id !== projectRow.value.id)
              return yield* Effect.fail(safeError('invalid-data', 'Stored Project identity failed validation'))
            const mainRows = yield* findMainCheckoutCandidates(projectId)
            if (mainRows.length !== 1)
              return yield* Effect.fail(safeError('invalid-data', 'Project must have exactly one main checkout'))
            const mainRow = mainRows[0]
            const mainCheckout = summarize(
              yield* decodeJson(workspaceCheckoutSchema)(mainRow.payload),
              'checkout',
              mainRow.id,
              128 * 1024,
            )
            if (
              mainCheckout.id !== mainRow.id ||
              mainCheckout.projectId !== projectId ||
              mainCheckout.projectId !== mainRow.projectId ||
              mainCheckout.kind !== (project.repositoryIdentity === undefined ? 'directory' : 'main')
            )
              return yield* Effect.fail(safeError('invalid-data', 'Stored main checkout membership failed validation'))
            const { total: totalOtherCheckouts } = yield* countOtherCheckouts({
              projectId,
              mainCheckoutId: mainCheckout.id,
            })
            const otherCheckouts: Array<WorkspaceCheckout> = []
            let checkoutCursor = page.afterCheckoutId
            let hasMore = false
            const singleCheckout = page.checkoutId || page.scratchConversationId
            for (let index = 0; index < (singleCheckout ? 1 : page.limit); index += 1) {
              const found = yield* (
                page.checkoutId
                  ? findOtherCheckoutById({ projectId, mainCheckoutId: mainCheckout.id, checkoutId: page.checkoutId })
                  : page.scratchConversationId
                    ? findChatFolderCheckout({ projectId, scratchConversationId: page.scratchConversationId })
                    : findOtherCheckoutAfter({ projectId, mainCheckoutId: mainCheckout.id, cursor: checkoutCursor })
              ).pipe(storedData)
              if (Option.isNone(found)) break
              const row = found.value
              const checkout = summarize(row.payload, 'checkout', row.id)
              if (checkout.id !== row.id || checkout.projectId !== projectId || checkout.projectId !== row.projectId)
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
            return yield* decodeProjectDetail({
              project,
              mainCheckout,
              otherCheckouts,
              totalOtherCheckouts,
              nextAfterCheckoutId: hasMore ? checkoutCursor : null,
            })
          }),
        )
      }),
    )

  const listTasks: WorkspaceStore['Service']['listTasks'] = (projectId, options) =>
    guard(
      Effect.gen(function* () {
        const { afterId, limit, includeArchived, includeDelegated } = yield* decodeTaskPageOptions(options ?? {}).pipe(
          Effect.map(value => ({
            afterId: value.afterId ?? '',
            limit: value.limit ?? 20,
            includeArchived: value.includeArchived ?? false,
            includeDelegated: value.includeDelegated ?? false,
          })),
        )
        const filter = { projectId, includeArchived, includeDelegated }
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const projectRow = yield* findProject(projectId).pipe(storedData)
            if (Option.isNone(projectRow)) return yield* Effect.fail(safeError('not-found', 'Project does not exist'))
            const project = projectRow.value.payload
            if (project.id !== projectId)
              return yield* Effect.fail(safeError('invalid-data', 'Stored Project identity failed validation'))
            if (project.isCoach) return { items: [], total: 0, nextAfterId: null }
            const { total } = yield* countTasks(filter)
            const items: Array<Task> = []
            let cursor = afterId
            let cursorActivityAt: string | null = null
            if (cursor !== '') {
              const { activityAt } = yield* findCursorActivity({ projectId, includeArchived, cursor })
              if (activityAt != null) cursorActivityAt = activityAt
            }
            let hasMore = false
            const rows = yield* findTaskPage({ ...filter, cursor, cursorActivityAt, pageSize: limit + 1 })
            hasMore = rows.length > limit
            for (const row of rows.slice(0, limit)) {
              const found = yield* findTaskRow(row.id).pipe(storedData)
              if (Option.isNone(found))
                return yield* Effect.fail(safeError('invalid-data', 'Stored Task disappeared during page read'))
              const taskRow = found.value
              const decodedTask = summarize(taskRow.payload, 'task', row.id)
              const delegatedFrom = Option.getOrNull(yield* findDelegatedFrom(row.id))
              const children = yield* countDelegatedChildren(row.id)
              const delegatedChildren = children.total === 0 ? null : children
              const task = {
                ...decodedTask,
                runtime: {
                  lastActivityAt: row.activityAt,
                  delegatedFrom,
                  delegatedChildren,
                  runStatus: row.runtimeRunStatus,
                  pendingRequestKind:
                    row.runtimePendingRequestKind === 'approval' || row.runtimePendingRequestKind === 'question'
                      ? row.runtimePendingRequestKind
                      : null,
                  latestRun:
                    row.latestRunMetadata == null
                      ? null
                      : yield* decodeJson(workspaceTaskLatestRunSchema)(row.latestRunMetadata),
                },
              }
              if (task.id !== row.id || task.projectId !== projectId || taskRow.projectId !== projectId)
                return yield* Effect.fail(safeError('invalid-data', 'Stored Task membership failed validation'))
              if (!(yield* appendEntityPageItem(items, task, total, 'Task'))) {
                hasMore = true
                break
              }
              cursor = task.id
              cursorActivityAt = row.activityAt
            }
            return yield* decodeTaskReadPage({
              items,
              total,
              nextAfterId: hasMore ? cursor : null,
            })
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
            const found = yield* findTaskRow(taskId).pipe(storedData)
            if (Option.isNone(found)) return yield* Effect.fail(safeError('not-found', 'Task does not exist'))
            const row = found.value
            const task = summarize(row.payload, 'task', row.id, 128 * 1024)
            if (task.id !== row.id || task.projectId !== row.projectId)
              return yield* Effect.fail(safeError('invalid-data', 'Stored Task membership failed validation'))
            const { total: totalConversations } = yield* countConversations(taskId)
            const conversations: Array<WorkspaceConversationRead> = []
            let conversationCursor = page.afterId
            let conversationsHaveMore = false
            for (let index = 0; index < page.limit; index += 1) {
              const next = yield* findConversationAfter({ taskId, cursor: conversationCursor }).pipe(storedData)
              if (Option.isNone(next)) break
              const conversationRow = next.value
              const conversation = summarize(conversationRow.payload, 'conversation', conversationRow.id)
              if (
                conversation.id !== conversationRow.id ||
                conversation.taskId !== taskId ||
                conversation.taskId !== conversationRow.taskId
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
            const delegatedFrom = Option.getOrNull(yield* findDelegatedFrom(taskId))
            const openedFrom = Option.getOrNull(yield* findOpenedFrom(taskId))
            const openedChats = (yield* findOpenedChats(taskId)).map(chat => ({ ...chat, title: chat.title ?? '' }))
            return yield* decodeTaskDetail({
              task,
              conversations,
              totalConversations,
              nextAfterConversationId: conversationsHaveMore ? conversationCursor : null,
              delegatedFrom,
              openedFrom,
              ...(openedChats.length > 0 ? { openedChats } : {}),
            })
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
            const taskRow = yield* findSnapshotTask(taskId).pipe(storedData)
            if (Option.isNone(taskRow)) return yield* Effect.fail(safeError('not-found', 'Task does not exist'))
            const { payload: taskPayload, sideChat } = taskRow.value
            const { high } = yield* findHighWatermark(undefined)
            const { total: totalRuns } = yield* countRuns(taskId)
            const runRows = yield* findSnapshotRuns({ taskId, runLimit })
            const RUN_SNAPSHOT_BYTE_CAPACITY = 1024 * 1024
            const runs: AgentRun[] = []
            const runContexts: WorkspaceRunContext[] = []
            let runBytes = 0
            let runPayloadTruncated = false
            for (const row of runRows) {
              const decoded = yield* decodeRun(row.payload)
              const failureTruncated = typeof decoded.failure === 'string' && decoded.failure.length > 1024
              const run = failureTruncated ? { ...decoded, failure: decoded.failure?.slice(0, 1024) } : decoded
              const context =
                row.intentRunId !== null
                  ? yield* decodeRunContext({
                      runId: run.id,
                      conversationId: row.conversationId,
                      checkoutId: row.checkoutId,
                      driverId: row.driverId,
                      connectionId: row.connectionId,
                      ...(row.modelId != null ? { modelId: row.modelId } : {}),
                      ...(row.modeId != null ? { modeId: row.modeId } : {}),
                      ...(row.workspacePath != null ? { workspacePath: row.workspacePath } : {}),
                      ...(row.accessMode != null ? { accessMode: row.accessMode } : {}),
                    })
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
            const runCoverage = {
              total: totalRuns,
              returned: runs.length,
              truncated: totalRuns > runs.length || runPayloadTruncated,
            }
            const deliveryLimit = Math.min(runLimit, 50)
            const deliveries = { taskId, limit: deliveryLimit }
            const responseCounts = yield* countResponses(taskId)
            const responses = (yield* findResponses(deliveries).pipe(storedData)).map(row => row.payload)
            // Full delivery bodies remain available through the cursor-paged history reads.
            const requestResponses = boundedItems(
              responses.map(intent => {
                if (Buffer.byteLength(encode(intent), 'utf8') <= 8192) return intent
                const { decision, ...preview } = intent
                return { ...preview, decisionKind: decision.kind, payloadTruncated: true }
              }),
              512 * 1024,
            )
            const steerCounts = yield* countSteers(taskId)
            const steers = (yield* findSteers(deliveries).pipe(storedData)).map(row => row.payload)
            const steerIntents = boundedItems(
              steers.map(intent => {
                if (Buffer.byteLength(encode(intent), 'utf8') <= 8192) return intent
                const { message, ...preview } = intent
                return { ...preview, messagePreview: message.slice(0, 512), payloadTruncated: true }
              }),
              512 * 1024,
            )
            const { total: queuedTotal } = yield* countQueuedFollowUps(taskId)
            const queuedRows = yield* findQueuedFollowUps(deliveries).pipe(storedData)
            const queue = yield* Effect.forEach(queuedRows, queuedFollowUpFromRow)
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
              total: responseCounts.total,
              pendingCount: responseCounts.pending,
              uncertainCount: responseCounts.uncertain,
              truncated:
                responseCounts.total > requestResponses.length ||
                requestResponses.some(intent => 'payloadTruncated' in intent),
            }
            const steerIntentSummary = {
              total: steerCounts.total,
              pendingCount: steerCounts.pending,
              uncertainCount: steerCounts.uncertain,
              truncated:
                steerCounts.total > steerIntents.length || steerIntents.some(intent => 'payloadTruncated' in intent),
            }
            const queuedFollowUpSummary = {
              total: queuedTotal,
              truncated: queuedTotal > queuedFollowUps.length,
            }
            return {
              task: { ...taskPayload, sideChat },
              runs,
              runContexts,
              runCoverage,
              requestResponses,
              steerIntents,
              queuedFollowUps,
              requestResponseSummary,
              steerIntentSummary,
              queuedFollowUpSummary,
              highWatermark: high,
            }
          }),
        )
      }),
    )

  return { listProjects, getProject, listTasks, readTaskDetail, readTaskSnapshot }
}

export type ProjectReads = ReturnType<typeof makeProjectReads>
