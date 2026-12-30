import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { taskSchema } from '@watchtower/shared/schemas/workspace'
import {
  type CreateTaskCommand,
  createTaskCommandSchema,
  type RenameTaskCommand,
  renameTaskCommandSchema,
  type SetTaskArchivedCommand,
  setTaskArchivedCommandSchema,
  taskCreationReceiptSchema,
  taskMutationReceiptSchema,
} from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { matchesReceipt, receiptFingerprint, type Receipts } from './receipts.js'
import {
  decodeInput,
  decodeJson,
  encode,
  payloadColumn,
  safeError,
  storedData,
  type WorkspaceStoreContext,
} from './store-support.js'

const decodeCreateTask = decodeInput(createTaskCommandSchema, 'Task creation data is invalid')
const decodeRenameTask = decodeInput(renameTaskCommandSchema, 'Task rename data is invalid')
const decodeSetTaskArchived = decodeInput(setTaskArchivedCommandSchema, 'Task archive data is invalid')
// A failure stays unmapped, which `guard` reports as database-unavailable.
const decodeTask = Schema.decodeEffect(taskSchema)

// `json_extract` yields whatever the payload holds; only the number 1 marks a hidden Project.
const hiddenFlag = Schema.NullOr(Schema.Union([Schema.Number, Schema.String]))
const projectKindRow = Schema.Struct({ coach: hiddenFlag, director: hiddenFlag })
// `archived` has no CHECK constraint, so it is read as the stored number and compared, never coerced.
const archivableTaskRow = Schema.Struct({ archived: Schema.Number, payload: Schema.fromJsonString(taskSchema) })
// Descendant payloads are decoded only for the rows that change, so a stored row this command skips cannot fail it.
const descendantTaskRow = Schema.Struct({ id: Schema.String, archived: Schema.Number, payload: Schema.String })
const openerRunRow = Schema.Struct({
  status: Schema.String,
  taskId: Schema.String,
  conversationId: Schema.NullOr(Schema.String),
  sideChat: Schema.Number,
  delegated: Schema.Number,
})
const openingDepthRow = Schema.Struct({ depth: Schema.Number })
const countRow = Schema.Struct({ total: Schema.Number })
/** A tool call that opens a chat arrives while the Run works or waits for an answer. */
const OPENING_RUN_STATUSES: ReadonlyArray<string> = ['starting', 'running', 'awaitingInput']

export function makeTasks(ctx: WorkspaceStoreContext, deps: Pick<Receipts, 'lookupReceipt'>) {
  const { sql, guard } = ctx
  const { lookupReceipt } = deps

  const findProjectKind = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: projectKindRow,
    execute: projectId => sql`
      SELECT json_extract(payload, '$.isCoach') AS coach, json_extract(payload, '$.isDirector') AS director
      FROM workspace_project WHERE id = ${projectId}
    `,
  })

  const findTask = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: payloadColumn(taskSchema),
    execute: taskId => sql`SELECT payload FROM workspace_task WHERE id = ${taskId}`,
  })

  const findArchivableTask = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: archivableTaskRow,
    execute: taskId => sql`SELECT archived, payload FROM workspace_task WHERE id = ${taskId}`,
  })

  // Delegated Tasks follow their parent into and out of the archive, at every depth.
  const findDescendantTasks = SqlSchema.findAll({
    Request: Schema.String,
    Result: descendantTaskRow,
    execute: taskId => sql`
      WITH RECURSIVE descendants(id) AS (
        SELECT child_task_id FROM workspace_delegation WHERE parent_task_id = ${taskId}
        UNION
        SELECT d.child_task_id FROM workspace_delegation d JOIN descendants ON d.parent_task_id = descendants.id
      )
      SELECT t.id, t.archived, t.payload FROM workspace_task t JOIN descendants ON descendants.id = t.id
      WHERE t.id <> ${taskId}
    `,
  })

  const findOpenerRun = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: openerRunRow,
    execute: runId => sql`
      SELECT r.status, r.task_id AS "taskId", i.conversation_id AS "conversationId", t.side_chat AS "sideChat",
        EXISTS (SELECT 1 FROM workspace_delegation d WHERE d.child_task_id = r.task_id) AS delegated
      FROM workspace_agent_run r
      JOIN workspace_task t ON t.id = r.task_id
      LEFT JOIN workspace_dispatch_intent i ON i.run_id = r.id
      WHERE r.id = ${runId}
    `,
  })

  const findOpeningDepth = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: openingDepthRow,
    execute: taskId => sql`SELECT depth FROM workspace_chat_opening WHERE opened_task_id = ${taskId}`,
  })

  const countOpenedByRun = SqlSchema.findOne({
    Request: Schema.String,
    Result: countRow,
    execute: runId => sql`SELECT COUNT(*) AS total FROM workspace_chat_opening WHERE opener_run_id = ${runId}`,
  })

  /** Runs inside the creating transaction so two parallel opens cannot both pass the limits. */
  const admitOpening = Effect.fn('WorkspaceTasks.admitOpening')(function* (
    openedBy: NonNullable<CreateTaskCommand['openedBy']>,
  ) {
    const run = yield* findOpenerRun(openedBy.runId).pipe(storedData)
    if (
      Option.isNone(run) ||
      run.value.taskId !== openedBy.taskId ||
      (run.value.conversationId !== null && run.value.conversationId !== openedBy.conversationId)
    )
      return yield* safeError('not-found', 'Opening Run does not exist for this Task')
    if (!OPENING_RUN_STATUSES.includes(run.value.status))
      return yield* safeError('invalid-transition', 'Opening Run is not active')
    if (run.value.sideChat === 1 || run.value.delegated === 1)
      return yield* safeError('membership-conflict', 'Side chats and Delegated Tasks cannot open chats')
    const parent = yield* findOpeningDepth(openedBy.taskId).pipe(storedData)
    const depth = Option.isSome(parent) ? parent.value.depth + 1 : 1
    if (depth !== openedBy.depth || depth > openedBy.limits.maxDepth)
      return yield* safeError('admission-conflict', 'Chat opening depth limit reached')
    const opened = yield* countOpenedByRun(openedBy.runId).pipe(storedData)
    if (opened.total >= openedBy.limits.maxPerRun)
      return yield* safeError('admission-conflict', 'This Run opened the most chats allowed')
  })

  const createTask = (command: Parameters<WorkspaceStore['Service']['createTask']>[0]) =>
    guard(
      Effect.gen(function* () {
        yield* decodeCreateTask(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const commandId = command.commandId ?? `internal:createTask:${command.task.id}`
            const { key: commandKey, prior } = yield* lookupReceipt(commandId)
            if (prior[0]) {
              if (!matchesReceipt(prior[0].fingerprint, 'createTask', command))
                return yield* safeError('command-conflict', 'Command ID was already used with different input')
              return { ...(yield* decodeJson(taskCreationReceiptSchema)(prior[0].payload)), replayed: true }
            }
            const project = yield* findProjectKind(command.task.projectId)
            if (Option.isNone(project)) return yield* safeError('not-found', 'Project does not exist')
            const { sideChat, ...task } = command.task
            const { openedBy } = command
            if (openedBy) {
              if (sideChat || project.value.coach === 1 || project.value.director === 1)
                return yield* safeError(
                  'membership-conflict',
                  'An opened chat is a top-level chat outside Coach and Director',
                )
              yield* admitOpening(openedBy)
            }
            if (project.value.director === 1) {
              if (sideChat) return yield* safeError('membership-conflict', 'Director chats cannot have side chats')
              const existing =
                yield* sql`SELECT 1 FROM workspace_task WHERE project_id = ${task.projectId} AND archived = 0 LIMIT 1`
              if (existing.length > 0)
                return yield* safeError(
                  'admission-conflict',
                  'Archive the current Director chat before creating another',
                )
            }
            if (project.value.coach === 1) {
              if (sideChat) return yield* safeError('membership-conflict', 'Coach chats cannot have side chats')
              const existing = yield* sql`SELECT 1 FROM workspace_task WHERE project_id = ${task.projectId} LIMIT 1`
              if (existing.length > 0)
                return yield* safeError('admission-conflict', 'Discard the current Coach chat before creating another')
            }
            yield* sql`INSERT INTO workspace_task (id, project_id, archived, side_chat, payload) VALUES (${task.id}, ${task.projectId}, 0, ${sideChat ? 1 : 0}, ${encode({ ...task, status: 'open', updatedAt: task.createdAt })})`
            yield* sql`INSERT INTO workspace_conversation (id, task_id, payload) VALUES (${command.conversation.id}, ${command.task.id}, ${encode({ ...command.conversation, taskId: command.task.id })})`
            if (openedBy)
              yield* sql`
                INSERT INTO workspace_chat_opening (opened_task_id, opened_conversation_id, opener_task_id, opener_conversation_id, opener_run_id, depth, created_at)
                VALUES (${task.id}, ${command.conversation.id}, ${openedBy.taskId}, ${openedBy.conversationId}, ${openedBy.runId}, ${openedBy.depth}, ${task.createdAt})
              `
            const result = {
              commandId,
              taskId: command.task.id,
              conversationId: command.conversation.id,
              replayed: false,
            }
            yield* sql`INSERT INTO workspace_command_receipt (command_id, fingerprint, payload) VALUES (${commandKey}, ${receiptFingerprint('createTask', command)}, ${encode(result)})`
            return result
          }),
        )
      }),
    )

  const renameTask: WorkspaceStore['Service']['renameTask'] = (command: RenameTaskCommand) =>
    guard(
      Effect.gen(function* () {
        yield* decodeRenameTask(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { key, prior } = yield* lookupReceipt(command.commandId)
            if (prior[0]) {
              if (
                !matchesReceipt(prior[0].fingerprint, 'renameTask', {
                  taskId: command.taskId,
                  title: command.title,
                })
              )
                return yield* safeError('command-conflict', 'Command ID was already used with different input')
              return { ...(yield* decodeJson(taskMutationReceiptSchema)(prior[0].payload)), replayed: true }
            }
            const row = yield* findTask(command.taskId).pipe(storedData)
            if (Option.isNone(row)) return yield* safeError('not-found', 'Task was not found')
            const task = row.value.payload
            const updatedTask = yield* decodeTask({
              ...task,
              title: command.title,
              updatedAt: command.updatedAt,
            })
            yield* sql`UPDATE workspace_task SET payload = ${encode(updatedTask)} WHERE id = ${command.taskId}`
            const result = {
              commandId: command.commandId,
              taskId: command.taskId,
              updatedAt: command.updatedAt,
              replayed: false,
            }
            yield* sql`INSERT INTO workspace_command_receipt (command_id, fingerprint, payload) VALUES (${key}, ${receiptFingerprint('renameTask', { taskId: command.taskId, title: command.title })}, ${encode(result)})`
            return result
          }),
        )
      }),
    )

  const setTaskArchived: WorkspaceStore['Service']['setTaskArchived'] = (command: SetTaskArchivedCommand) =>
    guard(
      Effect.gen(function* () {
        yield* decodeSetTaskArchived(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const fingerprintCommand = { taskId: command.taskId, archived: command.archived }
            const { key, prior } = yield* lookupReceipt(command.commandId)
            if (prior[0]) {
              if (!matchesReceipt(prior[0].fingerprint, 'setTaskArchived', fingerprintCommand))
                return yield* safeError('command-conflict', 'Command ID was already used with different input')
              return { ...(yield* decodeJson(taskMutationReceiptSchema)(prior[0].payload)), replayed: true }
            }
            const row = yield* findArchivableTask(command.taskId).pipe(storedData)
            if (Option.isNone(row)) return yield* safeError('not-found', 'Task was not found')
            const { archived, payload: task } = row.value
            const descendantRows = yield* findDescendantTasks(command.taskId)
            const descendantIds = descendantRows.map(descendant => descendant.id)
            if (command.archived && archived === 0) {
              const activeRuns = yield* sql`
                SELECT r.id FROM workspace_agent_run r
                LEFT JOIN workspace_dispatch_intent i ON i.run_id = r.id
                WHERE r.task_id IN ${sql.in([command.taskId, ...descendantIds])}
                  AND (r.status IN ('queued', 'starting', 'running', 'awaitingInput', 'interruptRequested')
                    OR (r.status IN ('uncertain', 'recoveryRequired')
                      AND COALESCE(i.state, 'pending') NOT IN ('settled', 'failed')))
                LIMIT 1
              `
              if (activeRuns.length > 0)
                return yield* safeError(
                  'invalid-transition',
                  descendantIds.length > 0
                    ? 'A Task whose own or Delegated Task Run is active or unresolved cannot be archived'
                    : 'A Task with an active or unresolved Run cannot be archived',
                )
            }
            const updatedTask = yield* decodeTask({
              ...task,
              status: command.archived ? 'archived' : 'open',
              archivedAt: command.archived ? command.updatedAt : null,
              updatedAt: command.updatedAt,
            })
            yield* sql`UPDATE workspace_task SET archived = ${command.archived ? 1 : 0}, payload = ${encode(updatedTask)} WHERE id = ${command.taskId}`
            for (const row of descendantRows) {
              if (row.archived === (command.archived ? 1 : 0)) continue
              const descendant = yield* decodeJson(taskSchema)(row.payload)
              const updatedDescendant = yield* decodeTask({
                ...descendant,
                status: command.archived ? 'archived' : 'open',
                archivedAt: command.archived ? command.updatedAt : null,
                updatedAt: command.updatedAt,
              })
              yield* sql`UPDATE workspace_task SET archived = ${command.archived ? 1 : 0}, payload = ${encode(updatedDescendant)} WHERE id = ${row.id}`
            }
            const result = {
              commandId: command.commandId,
              taskId: command.taskId,
              updatedAt: command.updatedAt,
              replayed: false,
            }
            yield* sql`INSERT INTO workspace_command_receipt (command_id, fingerprint, payload) VALUES (${key}, ${receiptFingerprint('setTaskArchived', fingerprintCommand)}, ${encode(result)})`
            return result
          }),
        )
      }),
    )

  return { createTask, renameTask, setTaskArchived }
}

export type Tasks = ReturnType<typeof makeTasks>
