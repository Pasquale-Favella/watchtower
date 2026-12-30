import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { agentRunStatusSchema } from '@watchtower/shared/schemas/execution'
import {
  claimScheduleCommandSchema,
  rearmScheduleCommandSchema,
  type SaveScheduleCommand,
  scheduleActionSchema,
  type ScheduleId,
  scheduleIdSchema,
  type ScheduleRun,
  type ScheduleRunId,
  scheduleRunIdSchema,
  scheduleRunSchema,
  scheduleTimingSchema,
  settleScheduleRunCommandSchema,
} from '@watchtower/shared/schemas/schedule'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import type { Outbox } from './outbox.js'
import { decodeInput, encode, safeError, storedData, type WorkspaceStoreContext } from './store-support.js'

export const SCHEDULE_RUNS_KEPT = 50

const decodeClaim = decodeInput(claimScheduleCommandSchema, 'Schedule claim is invalid')
const decodeRearm = decodeInput(rearmScheduleCommandSchema, 'Schedule due time is invalid')
const decodeSettlement = decodeInput(settleScheduleRunCommandSchema, 'Schedule settlement is invalid')

const scheduleRow = Schema.Struct({
  id: scheduleIdSchema,
  timing: Schema.fromJsonString(scheduleTimingSchema),
  action: Schema.fromJsonString(scheduleActionSchema),
  enabled: Schema.BooleanFromBit,
  revision: Schema.Number,
  nextDueAt: Schema.NullOr(Schema.Number),
})
const lastRunRow = Schema.Struct({ ...scheduleRunSchema.fields, agentRunStatus: Schema.NullOr(agentRunStatusSchema) })
const queuedRunRow = Schema.Struct({
  id: scheduleRunIdSchema,
  action: Schema.fromJsonString(scheduleActionSchema),
  timing: Schema.fromJsonString(scheduleTimingSchema),
  claimedAt: Schema.String,
  current: Schema.BooleanFromBit,
})
const queuedIdRow = Schema.Struct({ id: scheduleRunIdSchema, owed: Schema.BooleanFromBit })

const outboxKey = (runId: string) => `schedule.run:${runId}`

export function makeSchedules(ctx: WorkspaceStoreContext, deps: Pick<Outbox, 'enqueueOutboxEffect'>) {
  const { sql, guard } = ctx
  const { enqueueOutboxEffect } = deps

  const scheduleColumns = sql`id, timing, action, enabled, revision, next_due_at AS "nextDueAt"`

  const findSchedules = SqlSchema.findAll({
    Request: Schema.Void,
    Result: scheduleRow,
    execute: () => sql`SELECT ${scheduleColumns} FROM workspace_schedule ORDER BY created_at, id`,
  })

  const findSchedule = SqlSchema.findOneOption({
    Request: scheduleIdSchema,
    Result: scheduleRow,
    execute: id => sql`SELECT ${scheduleColumns} FROM workspace_schedule WHERE id = ${id}`,
  })

  const findLastRun = SqlSchema.findOneOption({
    Request: scheduleIdSchema,
    Result: lastRunRow,
    execute: scheduleId => sql`
      SELECT id, schedule_id AS "scheduleId", due_at AS "dueAt", status, reason, agent_run_id AS "agentRunId",
        created_at AS "createdAt", settled_at AS "settledAt",
        (SELECT status FROM workspace_agent_run a WHERE a.id = agent_run_id) AS "agentRunStatus"
      FROM workspace_schedule_run WHERE schedule_id = ${scheduleId} ORDER BY rowid DESC LIMIT 1
    `,
  })

  const findQueuedRun = SqlSchema.findOneOption({
    Request: scheduleRunIdSchema,
    Result: queuedRunRow,
    execute: id => sql`
      SELECT r.id, s.action, s.timing, r.created_at AS "claimedAt", r.revision = s.revision AS "current"
      FROM workspace_schedule_run r JOIN workspace_schedule s ON s.id = r.schedule_id
      WHERE r.id = ${id} AND r.status = 'queued'
    `,
  })

  /** `owed` is false when the outbox gave the start up, so it can never be settled. */
  const findQueuedRuns = SqlSchema.findAll({
    Request: scheduleIdSchema,
    Result: queuedIdRow,
    execute: scheduleId => sql`
      SELECT r.id, EXISTS (
        SELECT 1 FROM workspace_effect_outbox o
        WHERE o.dedupe_key = ${outboxKey('')} || r.id AND o.status IN ('pending', 'claimed')
      ) AS "owed"
      FROM workspace_schedule_run r WHERE r.schedule_id = ${scheduleId} AND r.status = 'queued'
    `,
  })

  /** A start the outbox gave up can never be settled, so it must not hold back a new one. */
  const hasOwedRun = Effect.fnUntraced(function* (scheduleId: ScheduleId, at: string) {
    let owed = false
    for (const queued of yield* storedData(findQueuedRuns(scheduleId))) {
      owed ||= queued.owed
      if (!queued.owed)
        yield* sql`
          UPDATE workspace_schedule_run SET status = 'failed', reason = 'unavailable', settled_at = ${at}
          WHERE id = ${queued.id}
        `
    }
    return owed
  })

  const insertRun = Effect.fnUntraced(function* (run: ScheduleRun, revision: number) {
    const { id, scheduleId, dueAt, status, reason, createdAt, settledAt } = run
    yield* sql`
      INSERT INTO workspace_schedule_run (id, schedule_id, revision, due_at, status, reason, created_at, settled_at)
      VALUES (${id}, ${scheduleId}, ${revision}, ${dueAt}, ${status}, ${reason}, ${createdAt}, ${settledAt})
    `
    // The latest agent it started stays, however many starts were skipped since: the next one may continue its chat.
    yield* sql`
      DELETE FROM workspace_schedule_run WHERE schedule_id = ${scheduleId} AND status <> 'queued' AND id NOT IN (
        SELECT id FROM workspace_schedule_run WHERE schedule_id = ${scheduleId} ORDER BY rowid DESC LIMIT ${SCHEDULE_RUNS_KEPT}
      ) AND rowid <> COALESCE((
        SELECT MAX(rowid) FROM workspace_schedule_run WHERE schedule_id = ${scheduleId} AND agent_run_id IS NOT NULL
      ), -1)
    `
    if (status === 'queued') yield* enqueueOutboxEffect({ _tag: 'schedule.run', runId: id }, createdAt, outboxKey(id))
  })

  /** Must run inside the caller's transaction. Refused while the last start still waits for its turn. */
  const queueRun = Effect.fnUntraced(function* (scheduleId: ScheduleId, runId: ScheduleRunId, at: string) {
    const found = yield* storedData(findSchedule(scheduleId))
    if (Option.isNone(found)) return yield* safeError('not-found', 'Schedule not found')
    if (yield* hasOwedRun(scheduleId, at)) return yield* safeError('admission-conflict', 'Schedule is already starting')
    yield* insertRun(
      {
        id: runId,
        scheduleId,
        dueAt: Date.parse(at),
        status: 'queued',
        reason: null,
        agentRunId: null,
        createdAt: at,
        settledAt: null,
      },
      found.value.revision,
    )
  })

  /** Must run inside the caller's transaction. A save that changes nothing keeps the due time. */
  const writeSchedule = Effect.fnUntraced(function* (command: SaveScheduleCommand) {
    const { id, savedAt, nextDueAt } = command
    const timing = encode(command.timing)
    const action = encode(command.action)
    const enabled = command.enabled ? 1 : 0
    yield* sql`
      INSERT INTO workspace_schedule (id, timing, action, enabled, revision, next_due_at, created_at, updated_at)
      VALUES (${id}, ${timing}, ${action}, ${enabled}, 1, ${nextDueAt}, ${savedAt}, ${savedAt})
      ON CONFLICT (id) DO UPDATE SET
        timing = excluded.timing, action = excluded.action, enabled = excluded.enabled,
        revision = revision + 1, next_due_at = excluded.next_due_at, updated_at = excluded.updated_at
      WHERE timing <> excluded.timing OR action <> excluded.action OR enabled <> excluded.enabled
    `
  })

  const readSchedules = Effect.gen(function* () {
    const rows = yield* findSchedules(undefined)
    return yield* Effect.forEach(rows, row =>
      Effect.map(findLastRun(row.id), lastRun => ({
        ...row,
        lastRun: Option.getOrNull(
          Option.map(lastRun, ({ agentRunStatus, ...run }) => ({ ...run, ...(agentRunStatus && { agentRunStatus }) })),
        ),
      })),
    )
  })

  const listSchedules: WorkspaceStore['Service']['listSchedules'] = () => guard(storedData(readSchedules))

  const claimSchedule: WorkspaceStore['Service']['claimSchedule'] = input =>
    guard(
      Effect.gen(function* () {
        const command = yield* decodeClaim(input)
        const { scheduleId, claimedAt } = command
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const found = yield* storedData(findSchedule(scheduleId))
            if (Option.isNone(found)) return null
            const schedule = found.value
            if (!schedule.enabled || schedule.revision !== command.revision || schedule.nextDueAt !== command.dueAt)
              return null
            const overlap = yield* hasOwedRun(scheduleId, claimedAt)
            const reason = !command.start ? ('missed' as const) : overlap ? ('overlap' as const) : null
            const run: ScheduleRun = {
              id: command.runId,
              scheduleId,
              dueAt: command.dueAt,
              status: reason ? 'skipped' : 'queued',
              reason,
              agentRunId: null,
              createdAt: claimedAt,
              settledAt: reason ? claimedAt : null,
            }
            yield* insertRun(run, command.revision)
            yield* sql`
              UPDATE workspace_schedule
              SET next_due_at = ${command.nextDueAt}, enabled = ${command.nextDueAt === null ? 0 : 1}
              WHERE id = ${scheduleId}
            `
            return run
          }),
        )
      }),
    )

  const rearmSchedule: WorkspaceStore['Service']['rearmSchedule'] = input =>
    guard(
      Effect.gen(function* () {
        const { scheduleId, revision, dueAt, nextDueAt } = yield* decodeRearm(input)
        yield* sql`
          UPDATE workspace_schedule SET next_due_at = ${nextDueAt}
          WHERE id = ${scheduleId} AND revision = ${revision} AND next_due_at = ${dueAt} AND enabled = 1
        `
      }),
    )

  const getQueuedScheduleRun: WorkspaceStore['Service']['getQueuedScheduleRun'] = runId =>
    guard(storedData(findQueuedRun(runId)).pipe(Effect.map(Option.getOrNull)))

  const settleScheduleRun: WorkspaceStore['Service']['settleScheduleRun'] = input =>
    guard(
      Effect.gen(function* () {
        const { runId, status, reason, agentRunId, settledAt } = yield* decodeSettlement(input)
        yield* sql`
          UPDATE workspace_schedule_run
          SET status = ${status}, reason = ${reason}, agent_run_id = ${agentRunId}, settled_at = ${settledAt}
          WHERE id = ${runId} AND status = 'queued'
        `
      }),
    )

  return {
    writeSchedule,
    queueRun,
    readSchedules,
    listSchedules,
    claimSchedule,
    rearmSchedule,
    getQueuedScheduleRun,
    settleScheduleRun,
  }
}

export type Schedules = ReturnType<typeof makeSchedules>
