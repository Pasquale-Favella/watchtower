import { queuedRunId } from '@watchtower/core/domain/execution/queued-run'
import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { directorMessagePrompt, directorRetryPrompt } from '@watchtower/shared/chat-message-text'
import { AUTOMATION_RUN_PREFIX } from '@watchtower/shared/schemas/automation'
import { chatMessageSenderSchema } from '@watchtower/shared/schemas/chat-messages'
import {
  approveDirectorProposalCommandSchema,
  createDirectorProposalCommandSchema,
  DEFAULT_DIRECTOR_SETTINGS,
  DIRECTOR_CHATS_MAX,
  DIRECTOR_LESSONS_MAX,
  directorChatFactsSchema,
  directorChatQuerySchema,
  type DirectorLesson,
  directorLessonSchema,
  type DirectorLessonView,
  type DirectorProposal,
  directorProposalQuerySchema,
  directorProposalSchema,
  type DirectorProposalView,
  directorSettingsSchema,
  dismissDirectorProposalCommandSchema,
  saveDirectorSettingsCommandSchema,
} from '@watchtower/shared/schemas/director'
import { type DirectorMessage, directorMessageSchema } from '@watchtower/shared/schemas/director-message'
import { agentAccessModeSchema, agentRunStatusSchema } from '@watchtower/shared/schemas/execution'
import { promptAttachmentsSchema } from '@watchtower/shared/schemas/prompt-context'
import { agentRunIdSchema, projectIdSchema } from '@watchtower/shared/schemas/workspace'
import { coachChatSchema } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'
import type { Fragment } from 'effect/sql/Statement'

import type { FollowUps } from './follow-ups.js'
import type { Outbox } from './outbox.js'
import type { Schedules } from './schedules.js'
import {
  decodeInput,
  encode,
  hiddenProject,
  orInvalidData,
  payloadColumn,
  safeError,
  storedData,
  type WorkspaceStoreContext,
} from './store-support.js'

const decodeSettings = decodeInput(saveDirectorSettingsCommandSchema, 'Director settings are invalid')
const decodeLesson = decodeInput(directorLessonSchema, 'Director lesson is invalid')
const decodeCreateProposal = decodeInput(createDirectorProposalCommandSchema, 'Director proposal is invalid')
const decodeApproval = decodeInput(approveDirectorProposalCommandSchema, 'Director approval is invalid')
const decodeDismissal = decodeInput(dismissDirectorProposalCommandSchema, 'Director dismissal is invalid')
const decodeProposalQuery = decodeInput(directorProposalQuerySchema, 'Director proposal query is invalid')
const decodeChatQuery = decodeInput(directorChatQuerySchema, 'Director chat query is invalid')

const MESSAGE_COMMAND = 'director-message:'

const totalRow = Schema.Struct({ total: Schema.Number })
const proposalRow = Schema.Struct({
  payload: Schema.fromJsonString(directorProposalSchema),
  projectId: projectIdSchema,
  chatTitle: Schema.String,
  stale: Schema.BooleanFromBit,
  queued: Schema.BooleanFromBit,
  resultStatus: Schema.NullOr(agentRunStatusSchema),
  resultFinishedAt: Schema.NullOr(Schema.String),
})
const chatStateRow = Schema.Struct({
  runId: agentRunIdSchema,
  accessMode: agentAccessModeSchema,
  open: Schema.BooleanFromBit,
  failed: Schema.BooleanFromBit,
  prompt: Schema.String,
  attachments: Schema.fromJsonString(promptAttachmentsSchema),
  origin: Schema.String,
  chatSender: Schema.NullOr(Schema.fromJsonString(chatMessageSenderSchema)),
  director: Schema.NullOr(Schema.fromJsonString(directorMessageSchema)),
})
const chatFactsRow = Schema.Struct({
  ...directorChatFactsSchema.fields,
  stoppedByUser: Schema.BooleanFromBit,
  pendingRequest: Schema.BooleanFromBit,
  queued: Schema.BooleanFromBit,
  activeDelegation: Schema.BooleanFromBit,
  handled: Schema.BooleanFromBit,
})

/** Kept through every retry, so another agent's words never become the user's. */
function writtenBy({
  origin,
  chatSender,
  director,
}: typeof chatStateRow.Type): Pick<DirectorMessage, 'sender' | 'author'> {
  if (chatSender) return { sender: chatSender }
  if (origin === 'delegation') return { author: 'delegation' }
  if (!director) return {}
  if (director.retry)
    return {
      ...(director.sender ? { sender: director.sender } : {}),
      ...(director.author ? { author: director.author } : {}),
    }
  return director.approvedBy === 'director' ? { author: 'director' } : {}
}

const proposalView = (row: typeof proposalRow.Type): DirectorProposalView => ({
  ...row.payload,
  status: row.payload.status === 'waiting' && row.stale ? 'expired' : row.payload.status,
  projectId: row.projectId,
  chatTitle: row.chatTitle,
  queued: row.queued,
  result: row.resultStatus ? { status: row.resultStatus, finishedAt: row.resultFinishedAt } : null,
})

export function makeDirector(
  ctx: WorkspaceStoreContext,
  deps: Pick<FollowUps, 'enqueueFollowUp'> & Pick<Outbox, 'enqueueFollowUpPump'> & Pick<Schedules, 'writeSchedule'>,
) {
  const { sql, guard } = ctx
  const { enqueueFollowUp, enqueueFollowUpPump, writeSchedule } = deps

  const latestRunId = (conversationId: Fragment) => sql`(
    SELECT latest.run_id FROM workspace_dispatch_intent latest
    JOIN workspace_agent_run latest_run ON latest_run.id = latest.run_id
    WHERE latest.conversation_id = ${conversationId}
    ORDER BY latest_run.rowid DESC LIMIT 1
  )`
  /** A chat Director may still write to: active, with nothing queued. */
  const openChat = sql`(t.archived = 0 AND NOT EXISTS (
    SELECT 1 FROM workspace_follow_up_queue q WHERE q.task_id = t.id
  ))`

  /** The final status does not say it: a turn can complete or fail after the user pressed Stop. */
  const stoppedByUser = (runId: Fragment) => sql`EXISTS (
    SELECT 1 FROM workspace_execution_event e WHERE e.run_id = ${runId} AND e.kind = 'runInterruptRequested'
      AND json_extract(e.payload, '$.shutdown') IS NULL
  )`

  const findDirectorChat = SqlSchema.findOneOption({
    Request: Schema.Void,
    Result: coachChatSchema,
    execute: () => sql`
      SELECT t.id AS "taskId", c.id AS "conversationId"
      FROM workspace_task t
      JOIN workspace_project p ON p.id = t.project_id
      JOIN workspace_conversation c ON c.task_id = t.id
      WHERE json_type(CASE WHEN json_valid(p.payload) THEN p.payload END, '$.isDirector') = 'true' AND t.archived = 0
      ORDER BY t.rowid DESC, c.rowid
      LIMIT 1
    `,
  })

  const findSettings = SqlSchema.findOneOption({
    Request: Schema.Void,
    Result: payloadColumn(directorSettingsSchema),
    execute: () => sql`SELECT payload FROM workspace_director_settings WHERE singleton = 1`,
  })

  const findLessons = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ ...payloadColumn(directorLessonSchema).fields, uses: Schema.Number }),
    execute: () => sql`
      SELECT l.payload, COALESCE(used.uses, 0) AS uses FROM workspace_director_lesson l
      LEFT JOIN (
        SELECT json_extract(payload, '$.lessonId') AS lesson_id, COUNT(*) AS uses
        FROM workspace_director_proposal GROUP BY lesson_id
      ) used ON used.lesson_id = l.id
      ORDER BY l.created_at DESC, l.id
    `,
  })

  const countOtherLessons = SqlSchema.findOne({
    Request: Schema.String,
    Result: totalRow,
    execute: id => sql`SELECT COUNT(*) AS total FROM workspace_director_lesson WHERE id <> ${id}`,
  })

  const proposalColumns = sql`
    d.payload, t.project_id AS "projectId",
    COALESCE(json_extract(t.payload, '$.title'), '') AS "chatTitle",
    (${latestRunId(sql`d.conversation_id`)} IS NOT d.after_run_id OR NOT ${openChat}) AS stale,
    EXISTS (
      SELECT 1 FROM workspace_follow_up_queue own WHERE own.command_id = ${MESSAGE_COMMAND} || d.id
    ) AS queued,
    result.status AS "resultStatus", json_extract(result.payload, '$.finishedAt') AS "resultFinishedAt"
  `

  const proposalSource = sql`
    FROM workspace_director_proposal d JOIN workspace_task t ON t.id = d.task_id
    LEFT JOIN workspace_agent_run result ON result.id = ${queuedRunId(MESSAGE_COMMAND)} || d.id
  `

  const findProposal = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: proposalRow,
    execute: id => sql`
      SELECT ${proposalColumns} ${proposalSource}
      WHERE d.id = ${id}
    `,
  })

  const findProposals = SqlSchema.findAll({
    Request: directorProposalQuerySchema,
    Result: proposalRow,
    execute: ({ limit, turn, projectId }) => sql`
      SELECT ${proposalColumns} ${proposalSource}
      WHERE 1 = 1
        ${turn ? sql`AND d.conversation_id = ${turn.conversationId} AND d.after_run_id = ${turn.afterRunId}` : sql``}
        ${projectId ? sql`AND t.project_id = ${projectId}` : sql``}
      ORDER BY d.created_at DESC, d.id LIMIT ${limit}
    `,
  })

  const findWaitingProposals = SqlSchema.findAll({
    Request: directorProposalQuerySchema,
    Result: proposalRow,
    execute: ({ limit, turn, projectId }) => sql`
      SELECT * FROM (
        SELECT ${proposalColumns}, d.created_at, d.id
        ${proposalSource}
        WHERE d.status = 'waiting'
          ${turn ? sql`AND d.conversation_id = ${turn.conversationId} AND d.after_run_id = ${turn.afterRunId}` : sql``}
          ${projectId ? sql`AND t.project_id = ${projectId}` : sql``}
      ) WHERE stale = 0
      ORDER BY created_at DESC, id LIMIT ${limit}
    `,
  })

  const findChatState = SqlSchema.findOneOption({
    Request: Schema.Struct({ taskId: Schema.String, conversationId: Schema.String }),
    Result: chatStateRow,
    execute: ({ taskId, conversationId }) => sql`
      SELECT r.id AS "runId", i.access_mode AS "accessMode",
        (r.status IN ('completed', 'failed') AND NOT ${stoppedByUser(sql`r.id`)} AND ${openChat}) AS open,
        r.status = 'failed' AS failed, i.prompt, i.attachments,
        COALESCE(m.origin, 'user') AS origin, m.chat_sender AS "chatSender", m.director
      FROM workspace_agent_run r
      JOIN workspace_dispatch_intent i ON i.run_id = r.id
      LEFT JOIN workspace_message m ON m.id = 'user:' || r.id
      JOIN workspace_task t ON t.id = r.task_id
      JOIN workspace_project p ON p.id = t.project_id
      WHERE r.id = ${latestRunId(sql`${conversationId}`)} AND t.id = ${taskId} AND t.side_chat = 0
        AND NOT ${hiddenProject(sql, sql`p.payload`)}
        AND NOT EXISTS (SELECT 1 FROM workspace_delegation child WHERE child.child_task_id = t.id)
    `,
  })

  const findChats = SqlSchema.findAll({
    Request: directorChatQuerySchema,
    Result: chatFactsRow,
    execute: ({ projectIds, stoppedAfter, taskId }) => sql`
      WITH chats AS (
        SELECT t.id, t.project_id, t.payload,
          (SELECT r.id FROM workspace_agent_run r WHERE r.task_id = t.id ORDER BY r.rowid DESC LIMIT 1) AS run_id
        FROM workspace_task t JOIN workspace_project p ON p.id = t.project_id
        WHERE t.project_id IN (SELECT value FROM json_each(${encode(projectIds)}))
          ${taskId ? sql`AND t.id = ${taskId}` : sql``}
          AND t.archived = 0 AND t.side_chat = 0 AND json_extract(p.payload, '$.archivedAt') IS NULL
          AND NOT ${hiddenProject(sql, sql`p.payload`)}
          AND NOT EXISTS (SELECT 1 FROM workspace_delegation child WHERE child.child_task_id = t.id)
      ), facts AS (
        SELECT chats.*, r.status, i.conversation_id, i.access_mode,
          COALESCE(json_extract(r.payload, '$.finishedAt'), r.submitted_at) AS stopped_at
        FROM chats
        JOIN workspace_agent_run r ON r.id = chats.run_id
        JOIN workspace_dispatch_intent i ON i.run_id = r.id
      )
      SELECT id AS "taskId", conversation_id AS "conversationId", project_id AS "projectId",
        COALESCE(json_extract(payload, '$.title'), '') AS title, run_id AS "runId", status AS "runStatus",
        stopped_at AS "stoppedAt", access_mode AS "accessMode",
        EXISTS (
          SELECT 1 FROM workspace_driver_request_state s WHERE s.run_id = facts.run_id AND s.state = 'pending'
        ) AS "pendingRequest",
        ${stoppedByUser(sql`facts.run_id`)} AS "stoppedByUser",
        EXISTS (SELECT 1 FROM workspace_follow_up_queue q WHERE q.task_id = facts.id) AS queued,
        EXISTS (
          SELECT 1 FROM workspace_delegation d WHERE d.parent_task_id = facts.id
            AND (d.settled_at IS NULL OR d.wake_state IN ('pending', 'queued'))
        ) AS "activeDelegation",
        EXISTS (
          SELECT 1 FROM workspace_director_proposal d
          WHERE d.conversation_id = facts.conversation_id AND d.after_run_id = facts.run_id
        ) AS handled,
        (
          SELECT COUNT(*) FROM workspace_director_checked_turn c
          JOIN workspace_agent_run own ON own.id = c.director_run_id
          WHERE c.run_id = facts.run_id AND own.status <> 'failed'
        ) AS checks,
        (SELECT COUNT(*) FROM workspace_director_checked_turn c WHERE c.run_id = facts.run_id) AS "checkAttempts",
        (
          SELECT COUNT(*) FROM workspace_message m
          WHERE m.conversation_id = facts.conversation_id AND m.origin = 'director'
            AND json_extract(m.director, '$.approvedBy') = 'director' AND m.rowid > COALESCE((
            SELECT MAX(own.rowid) FROM workspace_message own
            WHERE own.conversation_id = facts.conversation_id AND own.role = 'user' AND (
              (own.origin = 'user' AND own.run_id NOT LIKE ${`${AUTOMATION_RUN_PREFIX}%`}) OR json_extract(own.director, '$.approvedBy') = 'user' OR EXISTS (
              SELECT 1 FROM workspace_steer_intent s
              WHERE s.run_id = own.run_id AND json_extract(s.payload, '$.chatSender') IS NULL
            ))
          ), 0)
        ) AS "directorMessages"
      FROM facts
      ${stoppedAfter ? sql`WHERE julianday(stopped_at) >= julianday(${stoppedAfter})` : sql``}
      ORDER BY status IN ('completed', 'failed') AND handled = 0 DESC, julianday(stopped_at) DESC, id
      LIMIT ${DIRECTOR_CHATS_MAX}
    `,
  })

  const recordDirectorCheck: WorkspaceStore['Service']['recordDirectorCheck'] = (directorRunId, runIds) =>
    guard(
      sql`
        INSERT OR IGNORE INTO workspace_director_checked_turn (run_id, director_run_id)
        SELECT value, ${directorRunId} FROM json_each(${encode(runIds)})
      `.pipe(Effect.asVoid),
    )

  const requireProposal = Effect.fnUntraced(function* (id: string) {
    const row = yield* storedData(findProposal(id))
    if (Option.isNone(row)) return yield* safeError('not-found', 'Director proposal does not exist')
    return row.value
  })

  const settle = (proposal: DirectorProposal) =>
    sql`UPDATE workspace_director_proposal SET status = ${proposal.status}, payload = ${encode(proposal)} WHERE id = ${proposal.id}`

  const getDirectorChat: WorkspaceStore['Service']['getDirectorChat'] = () =>
    guard(
      findDirectorChat(undefined).pipe(
        orInvalidData('Director chat identity is invalid'),
        Effect.map(Option.getOrNull),
      ),
    )

  const readDirectorSettings: WorkspaceStore['Service']['readDirectorSettings'] = () =>
    guard(
      storedData(findSettings(undefined)).pipe(
        Effect.map(Option.match({ onNone: () => DEFAULT_DIRECTOR_SETTINGS, onSome: row => row.payload })),
      ),
    )

  const saveDirectorSettings: WorkspaceStore['Service']['saveDirectorSettings'] = input =>
    guard(
      Effect.gen(function* () {
        const { settings, schedule } = yield* decodeSettings(input)
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`
              INSERT INTO workspace_director_settings (singleton, payload) VALUES (1, ${encode(settings)})
              ON CONFLICT (singleton) DO UPDATE SET payload = excluded.payload
            `
            yield* writeSchedule(schedule)
          }),
        )
      }),
    )

  const listDirectorLessons: WorkspaceStore['Service']['listDirectorLessons'] = () =>
    guard(
      storedData(findLessons(undefined)).pipe(
        Effect.map(rows => rows.map(({ payload, uses }): DirectorLessonView => ({ ...payload, uses }))),
      ),
    )

  /** Counts and writes, so it runs inside the transaction of its caller. */
  const writeLesson = Effect.fnUntraced(function* (lesson: DirectorLesson) {
    const { total } = yield* countOtherLessons(lesson.id)
    if (total >= DIRECTOR_LESSONS_MAX)
      return yield* safeError('admission-conflict', 'Director already has the most lessons allowed')
    yield* sql`
      INSERT INTO workspace_director_lesson (id, payload, created_at)
      VALUES (${lesson.id}, ${encode(lesson)}, ${lesson.createdAt})
      ON CONFLICT (id) DO UPDATE SET payload = excluded.payload
    `
  })

  const saveDirectorLesson: WorkspaceStore['Service']['saveDirectorLesson'] = input =>
    guard(Effect.flatMap(decodeLesson(input), lesson => sql.withTransaction(writeLesson(lesson))))

  const deleteDirectorLesson: WorkspaceStore['Service']['deleteDirectorLesson'] = id =>
    guard(sql`DELETE FROM workspace_director_lesson WHERE id = ${id}`.pipe(Effect.asVoid))

  const listDirectorChats: WorkspaceStore['Service']['listDirectorChats'] = input =>
    guard(
      Effect.gen(function* () {
        const query = yield* decodeChatQuery(input)
        if (query.projectIds.length === 0) return []
        return yield* storedData(findChats(query))
      }),
    )

  const listDirectorProposals: WorkspaceStore['Service']['listDirectorProposals'] = input =>
    guard(
      Effect.gen(function* () {
        const query = yield* decodeProposalQuery(input)
        const rows = yield* storedData(query.waitingOnly ? findWaitingProposals(query) : findProposals(query))
        return rows.map(proposalView)
      }),
    )

  /** Idempotent on the proposal id. */
  const createDirectorProposal: WorkspaceStore['Service']['createDirectorProposal'] = input =>
    guard(
      Effect.gen(function* () {
        const command = yield* decodeCreateProposal(input)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const existing = yield* storedData(findProposal(command.id))
            if (Option.isSome(existing)) {
              const { conversationId, afterRunId } = existing.value.payload
              if (conversationId !== command.conversationId || afterRunId !== command.afterRunId)
                return yield* safeError('command-conflict', 'Proposal ID was already used for another turn')
              return proposalView(existing.value)
            }
            const chat = yield* storedData(findChatState(command))
            if (Option.isNone(chat)) return yield* safeError('not-found', 'Chat does not exist for Director')
            if (!chat.value.open || chat.value.runId !== command.afterRunId)
              return yield* safeError('stale-request', 'The chat moved on since Director read it')
            const covered = yield* sql`
              SELECT 1 FROM workspace_director_proposal
              WHERE conversation_id = ${command.conversationId} AND after_run_id = ${command.afterRunId}
            `
            if (covered.length > 0)
              return yield* safeError('admission-conflict', 'Director already has a proposal for this turn')
            if (command.outcome === 'retry' && !chat.value.failed)
              return yield* safeError('invalid-transition', 'Only a failed turn can start again')
            const noted = command.outcome === 'finished' || command.outcome === 'skipped'
            const proposal: DirectorProposal = {
              ...command,
              sentMessage: null,
              status: noted ? 'noted' : 'waiting',
              approvedBy: null,
              settledAt: noted ? command.createdAt : null,
            }
            yield* sql`
              INSERT INTO workspace_director_proposal (id, task_id, conversation_id, after_run_id, status, payload, created_at)
              VALUES (${proposal.id}, ${proposal.taskId}, ${proposal.conversationId}, ${proposal.afterRunId}, ${proposal.status}, ${encode(proposal)}, ${proposal.createdAt})
            `
            return proposalView(yield* requireProposal(proposal.id))
          }),
        )
      }),
    )

  /** One transaction, so an approval is delivered once and its lesson is never kept without it. */
  const approveDirectorProposal: WorkspaceStore['Service']['approveDirectorProposal'] = input =>
    guard(
      Effect.gen(function* () {
        const { proposalId, approvedBy, message, approvedAt, lesson } = yield* decodeApproval(input)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const row = yield* requireProposal(proposalId)
            const { payload: proposal } = row
            if (proposal.status === 'sent') return proposalView(row)
            // The user may still answer a chat after dismissing Director's draft for it.
            if (proposal.status !== 'waiting' && approvedBy !== 'user')
              return yield* safeError('invalid-transition', 'Director proposal is already settled')
            const chat = yield* storedData(findChatState(proposal))
            if (row.stale || Option.isNone(chat) || !chat.value.open) return proposalView({ ...row, stale: true })
            const retry = message === null
            // The user may order it whatever Director had concluded.
            if (retry && (!chat.value.failed || (proposal.outcome !== 'retry' && approvedBy !== 'user')))
              return yield* safeError('invalid-transition', 'Director approval needs a message')
            if (lesson) yield* writeLesson(lesson)
            yield* enqueueFollowUp({
              commandId: `${MESSAGE_COMMAND}${proposal.id}`,
              issuedAt: approvedAt,
              taskId: proposal.taskId,
              conversationId: proposal.conversationId,
              ...(retry
                ? { prompt: directorRetryPrompt(chat.value.prompt), attachments: chat.value.attachments }
                : { prompt: directorMessagePrompt(approvedBy, message) }),
              accessMode: chat.value.accessMode,
              origin: 'director',
              director: {
                proposalId: proposal.id,
                approvedBy,
                ...(retry ? { retry, ...writtenBy(chat.value) } : {}),
              },
            })
            yield* enqueueFollowUpPump('director-message')
            const sent: DirectorProposal = {
              ...proposal,
              status: 'sent',
              sentMessage: message,
              approvedBy,
              settledAt: approvedAt,
            }
            yield* settle(sent)
            return proposalView({ ...row, payload: sent })
          }),
        )
      }),
    )

  const dismissDirectorProposal: WorkspaceStore['Service']['dismissDirectorProposal'] = input =>
    guard(
      Effect.gen(function* () {
        const { proposalId, dismissedAt } = yield* decodeDismissal(input)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const row = yield* requireProposal(proposalId)
            if (row.payload.status === 'dismissed') return proposalView(row)
            if (row.payload.status !== 'waiting')
              return yield* safeError('invalid-transition', 'Director proposal is already settled')
            const dismissed: DirectorProposal = { ...row.payload, status: 'dismissed', settledAt: dismissedAt }
            yield* settle(dismissed)
            return proposalView({ ...row, payload: dismissed })
          }),
        )
      }),
    )

  return {
    writeLesson,
    getDirectorChat,
    readDirectorSettings,
    saveDirectorSettings,
    recordDirectorCheck,
    listDirectorLessons,
    saveDirectorLesson,
    deleteDirectorLesson,
    listDirectorChats,
    listDirectorProposals,
    createDirectorProposal,
    approveDirectorProposal,
    dismissDirectorProposal,
  }
}
