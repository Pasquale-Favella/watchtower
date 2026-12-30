import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { AUTOMATION_RUN_PREFIX } from '@watchtower/shared/schemas/automation'
import type { DirectorLesson } from '@watchtower/shared/schemas/director'
import {
  answerDirectorSuggestionsCommandSchema,
  DIRECTOR_LEARN_MESSAGE_CHARS,
  DIRECTOR_LEARN_MESSAGES_MAX,
  DIRECTOR_LEARN_MESSAGES_PER_CHAT,
  type DirectorReading,
  directorReadingSchema,
  directorSuggestionSchema,
  directorSuggestionStatusSchema,
  directorUserMessageQuerySchema,
  directorUserMessageSchema,
  finishDirectorReadingCommandSchema,
} from '@watchtower/shared/schemas/director-learning'
import { agentRunStatusSchema } from '@watchtower/shared/schemas/execution'
import { projectIdSchema } from '@watchtower/shared/schemas/workspace'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import {
  decodeInput,
  encode,
  hiddenProject,
  payloadColumn,
  safeError,
  storedData,
  type WorkspaceStoreContext,
} from './store-support.js'

const decodeMessageQuery = decodeInput(directorUserMessageQuerySchema, 'Director message query is invalid')
const decodeReading = decodeInput(directorReadingSchema, 'Director reading is invalid')
const decodeFinish = decodeInput(finishDirectorReadingCommandSchema, 'Director suggestions are invalid')
const decodeAnswer = decodeInput(answerDirectorSuggestionsCommandSchema, 'Director suggestion answer is invalid')

/** Every rejected rule stays stored; this bounds what one read returns. */
const REJECTED_READ_MAX = 500

const readingRow = Schema.Struct({
  payload: Schema.fromJsonString(directorReadingSchema),
  runStatus: Schema.NullOr(agentRunStatusSchema),
})
const readUpToRow = Schema.Struct({ projectId: projectIdSchema, upTo: Schema.Number })
const suggestionStatusRow = Schema.Struct({ status: directorSuggestionStatusSchema })

export function makeDirectorLearning(
  ctx: WorkspaceStoreContext,
  deps: { readonly writeLesson: (lesson: DirectorLesson) => Effect.Effect<void, unknown> },
) {
  const { sql, guard } = ctx

  const findMessages = SqlSchema.findAll({
    Request: directorUserMessageQuerySchema,
    Result: directorUserMessageSchema,
    execute: ({ ranges }) => sql`
      WITH said AS (
        SELECT e.sequence AS id, t.project_id, t.id AS task_id, i.conversation_id,
          COALESCE(json_extract(t.payload, '$.title'), '') AS title,
          trim(CASE e.kind WHEN 'runQueued' THEN m.content ELSE json_extract(e.payload, '$.message') END) AS text
        FROM json_each(${encode(ranges)}) read
        JOIN workspace_project p ON p.id = json_extract(read.value, '$.projectId')
        JOIN workspace_task t ON t.project_id = p.id
        JOIN workspace_execution_event e ON e.task_id = t.id AND e.kind IN ('runQueued', 'steerRecorded')
        JOIN workspace_dispatch_intent i ON i.run_id = e.run_id
        LEFT JOIN workspace_message m ON m.id = 'user:' || e.run_id
        WHERE e.sequence > json_extract(read.value, '$.after')
          AND e.sequence <= COALESCE(json_extract(read.value, '$.upTo'), e.sequence)
          AND t.side_chat = 0 AND json_extract(p.payload, '$.archivedAt') IS NULL AND NOT ${hiddenProject(sql, sql`p.payload`)}
          AND NOT EXISTS (SELECT 1 FROM workspace_delegation child WHERE child.child_task_id = t.id)
          AND CASE e.kind
            WHEN 'runQueued' THEN m.origin = 'user' AND e.run_id NOT LIKE ${`${AUTOMATION_RUN_PREFIX}%`}
            ELSE json_extract(e.payload, '$.chatSender') IS NULL
          END
      ), ranked AS (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY id DESC) AS place FROM said WHERE text <> ''
      )
      SELECT id, project_id AS "projectId", task_id AS "taskId", conversation_id AS "conversationId",
        title AS "chatTitle", substr(text, 1, ${DIRECTOR_LEARN_MESSAGE_CHARS}) AS text
      FROM ranked WHERE place <= ${DIRECTOR_LEARN_MESSAGES_PER_CHAT}
      ORDER BY id DESC LIMIT ${DIRECTOR_LEARN_MESSAGES_MAX}
    `,
  })

  const findReading = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: payloadColumn(directorReadingSchema),
    execute: runId => sql`SELECT payload FROM workspace_director_reading WHERE run_id = ${runId}`,
  })

  /** One whose agent never started is not shown. */
  const findLatestReading = SqlSchema.findOneOption({
    Request: Schema.Void,
    Result: readingRow,
    execute: () => sql`
      SELECT d.payload, r.status AS "runStatus" FROM workspace_director_reading d
      LEFT JOIN workspace_agent_run r ON r.id = d.run_id
      WHERE d.finished = 1 OR r.id IS NOT NULL
      ORDER BY d.rowid DESC LIMIT 1
    `,
  })

  const findReadUpTo = SqlSchema.findAll({
    Request: Schema.Void,
    Result: readUpToRow,
    execute: () => sql`
      SELECT json_extract(range.value, '$.projectId') AS "projectId", MAX(json_extract(range.value, '$.upTo')) AS "upTo"
      FROM workspace_director_reading d, json_each(d.payload, '$.ranges') range
      WHERE d.finished = 1 GROUP BY 1
    `,
  })

  const findSuggestions = SqlSchema.findAll({
    Request: directorSuggestionStatusSchema,
    Result: payloadColumn(directorSuggestionSchema),
    execute: status => sql`
      SELECT payload FROM workspace_director_suggestion WHERE status = ${status}
      ORDER BY rowid DESC LIMIT ${REJECTED_READ_MAX}
    `,
  })

  const findStatus = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: suggestionStatusRow,
    execute: id => sql`SELECT status FROM workspace_director_suggestion WHERE id = ${id}`,
  })

  const saveReading = (reading: DirectorReading) => sql`
    INSERT INTO workspace_director_reading (run_id, finished, payload)
    VALUES (${reading.runId}, ${reading.finishedAt === null ? 0 : 1}, ${encode(reading)})
    ON CONFLICT (run_id) DO UPDATE SET finished = excluded.finished, payload = excluded.payload
  `

  const listDirectorUserMessages: WorkspaceStore['Service']['listDirectorUserMessages'] = input =>
    guard(Effect.flatMap(decodeMessageQuery(input), query => storedData(findMessages(query))))

  const getDirectorReading: WorkspaceStore['Service']['getDirectorReading'] = runId =>
    guard(
      storedData(findReading(runId)).pipe(
        Effect.map(Option.match({ onNone: () => null, onSome: ({ payload }) => payload })),
      ),
    )

  const startDirectorReading: WorkspaceStore['Service']['startDirectorReading'] = input =>
    guard(Effect.flatMap(decodeReading(input), reading => Effect.asVoid(saveReading(reading))))

  const readDirectorLearning: WorkspaceStore['Service']['readDirectorLearning'] = () =>
    guard(
      sql.withTransaction(
        Effect.gen(function* () {
          const reading = yield* storedData(findLatestReading(undefined))
          const waiting = yield* storedData(findSuggestions('waiting'))
          const rejected = yield* storedData(findSuggestions('rejected'))
          return {
            reading: Option.match(reading, {
              onNone: () => null,
              onSome: ({ payload, runStatus }) => ({ ...payload, runStatus }),
            }),
            readUpTo: yield* storedData(findReadUpTo(undefined)),
            // As Director listed them, the surest first.
            waiting: waiting.map(({ payload }) => payload).reverse(),
            rejected: rejected.map(({ payload: { text, scope } }) => ({ text, scope })),
          }
        }),
      ),
    )

  /** Moves the next reading forward and keeps the suggestions, or neither. */
  const finishDirectorReading: WorkspaceStore['Service']['finishDirectorReading'] = input =>
    guard(
      Effect.gen(function* () {
        const { runId, suggestions, leftOut, finishedAt } = yield* decodeFinish(input)
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const reading = yield* storedData(findReading(runId))
            if (Option.isNone(reading)) return yield* safeError('not-found', 'Director reading does not exist')
            if (reading.value.payload.finishedAt !== null)
              return yield* safeError('invalid-transition', 'Director reading is already finished')
            for (const suggestion of suggestions)
              yield* sql`
                INSERT INTO workspace_director_suggestion (id, status, payload)
                VALUES (${suggestion.id}, 'waiting', ${encode(suggestion)})
              `
            yield* saveReading({ ...reading.value.payload, leftOut, finishedAt })
          }),
        )
      }),
    )

  const answerDirectorSuggestions: WorkspaceStore['Service']['answerDirectorSuggestions'] = input =>
    guard(
      Effect.gen(function* () {
        const command = yield* decodeAnswer(input)
        if (command._tag === 'reject') {
          yield* sql`
            UPDATE workspace_director_suggestion SET status = 'rejected'
            WHERE status = 'waiting' AND id IN (SELECT value FROM json_each(${encode(command.suggestionIds)}))
          `
          return
        }
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const found = yield* storedData(findStatus(command.suggestionId))
            if (Option.isNone(found)) return yield* safeError('not-found', 'Director suggestion does not exist')
            if (found.value.status === 'approved') return
            if (found.value.status === 'rejected')
              return yield* safeError('invalid-transition', 'Director suggestion was rejected')
            yield* deps.writeLesson(command.lesson)
            yield* sql`UPDATE workspace_director_suggestion SET status = 'approved' WHERE id = ${command.suggestionId}`
          }),
        )
      }),
    )

  return {
    listDirectorUserMessages,
    getDirectorReading,
    startDirectorReading,
    readDirectorLearning,
    finishDirectorReading,
    answerDirectorSuggestions,
  }
}
