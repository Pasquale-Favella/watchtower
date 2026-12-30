import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import {
  automationChatSchema,
  type AutomationRun,
  AUTOMATIONS_MAX,
  automationSchema,
  type AutomationView,
  saveAutomationCommandSchema,
  startAutomationCommandSchema,
} from '@watchtower/shared/schemas/automation'
import { agentRunStatusSchema } from '@watchtower/shared/schemas/execution'
import { type ScheduleId, scheduleIdSchema, scheduleRunSchema } from '@watchtower/shared/schemas/schedule'
import { conversationIdSchema, projectIdSchema, taskIdSchema } from '@watchtower/shared/schemas/workspace'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { SCHEDULE_RUNS_KEPT, type Schedules } from './schedules.js'
import { decodeInput, encode, safeError, storedData, type WorkspaceStoreContext } from './store-support.js'

const decodeSave = decodeInput(saveAutomationCommandSchema, 'Automation is invalid')
const decodeStart = decodeInput(startAutomationCommandSchema, 'Automation start is invalid')

const automationRow = Schema.Struct({ payload: Schema.fromJsonString(automationSchema) })
const totalRow = Schema.Struct({ total: Schema.Number })
const lastChatRow = Schema.Struct({ ...automationChatSchema.fields, runStatus: agentRunStatusSchema })
const runRow = Schema.Struct({
  ...scheduleRunSchema.fields,
  agentRunStatus: Schema.NullOr(agentRunStatusSchema),
  taskId: Schema.NullOr(taskIdSchema),
  conversationId: Schema.NullOr(conversationIdSchema),
  projectId: Schema.NullOr(projectIdSchema),
  title: Schema.NullOr(Schema.String),
})

export function makeAutomations(
  ctx: WorkspaceStoreContext,
  deps: Pick<Schedules, 'writeSchedule' | 'queueRun' | 'readSchedules'>,
) {
  const { sql, guard } = ctx
  const { writeSchedule, queueRun, readSchedules } = deps

  const title = sql`json_extract(t.payload, '$.title')`

  const findAutomations = SqlSchema.findAll({
    Request: Schema.Void,
    Result: automationRow,
    execute: () => sql`SELECT payload FROM workspace_automation ORDER BY created_at DESC, id`,
  })

  const countOthers = SqlSchema.findOne({
    Request: scheduleIdSchema,
    Result: totalRow,
    execute: id => sql`SELECT COUNT(*) AS total FROM workspace_automation WHERE id <> ${id}`,
  })

  const findLastChat = SqlSchema.findOneOption({
    Request: scheduleIdSchema,
    Result: lastChatRow,
    execute: id => sql`
      SELECT t.id AS "taskId", d.conversation_id AS "conversationId", t.project_id AS "projectId", ${title} AS "title",
        a.status AS "runStatus"
      FROM (
        SELECT agent_run_id FROM workspace_schedule_run
        WHERE schedule_id = ${id} AND agent_run_id IS NOT NULL ORDER BY rowid DESC LIMIT 1
      ) r
      JOIN workspace_agent_run a ON a.id = r.agent_run_id
      JOIN workspace_dispatch_intent d ON d.run_id = a.id
      JOIN workspace_task t ON t.id = a.task_id AND t.archived = 0
    `,
  })

  const findRuns = SqlSchema.findAll({
    Request: scheduleIdSchema,
    Result: runRow,
    execute: id => sql`
      SELECT r.id, r.schedule_id AS "scheduleId", r.due_at AS "dueAt", r.status, r.reason,
        r.agent_run_id AS "agentRunId", r.created_at AS "createdAt", r.settled_at AS "settledAt",
        a.status AS "agentRunStatus", t.id AS "taskId", d.conversation_id AS "conversationId",
        t.project_id AS "projectId", ${title} AS "title"
      FROM workspace_schedule_run r
      LEFT JOIN workspace_agent_run a ON a.id = r.agent_run_id
      LEFT JOIN workspace_dispatch_intent d ON d.run_id = a.id
      LEFT JOIN workspace_task t ON t.id = a.task_id
      WHERE r.schedule_id = ${id} ORDER BY r.rowid DESC LIMIT ${SCHEDULE_RUNS_KEPT}
    `,
  })

  const listAutomations: WorkspaceStore['Service']['listAutomations'] = () =>
    guard(
      storedData(
        Effect.gen(function* () {
          const rows = yield* findAutomations(undefined)
          if (rows.length === 0) return []
          const schedules = new Map((yield* readSchedules).map(schedule => [schedule.id, schedule]))
          const views: Array<AutomationView> = []
          for (const { payload } of rows) {
            const schedule = schedules.get(payload.id)
            if (!schedule) continue
            const { timing, enabled, nextDueAt, lastRun } = schedule
            const lastChat = Option.getOrNull(yield* findLastChat(payload.id))
            views.push({ ...payload, timing, enabled, nextDueAt, lastRun, lastChat })
          }
          return views
        }),
      ),
    )

  const saveAutomation: WorkspaceStore['Service']['saveAutomation'] = input =>
    guard(
      Effect.gen(function* () {
        const { automation, timing, enabled, nextDueAt } = yield* decodeSave(input)
        const { id } = automation
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const { total } = yield* countOthers(id)
            if (total >= AUTOMATIONS_MAX)
              return yield* safeError('admission-conflict', 'The most automations allowed are already saved')
            yield* writeSchedule({
              id,
              timing,
              action: { _tag: 'automation.run', automationId: id },
              enabled,
              nextDueAt,
              savedAt: automation.updatedAt,
            })
            yield* sql`
              INSERT INTO workspace_automation (id, payload, created_at)
              VALUES (${id}, ${encode(automation)}, ${automation.createdAt})
              ON CONFLICT (id) DO UPDATE SET payload = excluded.payload
            `
          }),
        )
      }),
    )

  /** Its chats stay; only the schedule and its history go. */
  const deleteAutomation: WorkspaceStore['Service']['deleteAutomation'] = (id: ScheduleId) =>
    guard(
      sql`DELETE FROM workspace_schedule WHERE id = ${id} AND id IN (SELECT id FROM workspace_automation)`.pipe(
        Effect.asVoid,
      ),
    )

  const startAutomation: WorkspaceStore['Service']['startAutomation'] = input =>
    guard(
      Effect.flatMap(decodeStart(input), ({ automationId, runId, startedAt }) =>
        sql.withTransaction(queueRun(automationId, runId, startedAt)),
      ),
    )

  const listAutomationRuns: WorkspaceStore['Service']['listAutomationRuns'] = id =>
    guard(
      storedData(findRuns(id)).pipe(
        Effect.map(rows =>
          rows.map(
            ({ agentRunStatus, taskId, conversationId, projectId, title: chatTitle, ...run }): AutomationRun => ({
              ...run,
              ...(agentRunStatus && { agentRunStatus }),
              chat:
                taskId && conversationId && projectId
                  ? { taskId, conversationId, projectId, title: chatTitle ?? '' }
                  : null,
            }),
          ),
        ),
      ),
    )

  return { listAutomations, saveAutomation, deleteAutomation, startAutomation, listAutomationRuns }
}
