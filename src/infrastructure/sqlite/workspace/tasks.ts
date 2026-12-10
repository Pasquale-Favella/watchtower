import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import { matchesReceipt, receiptFingerprint, type Receipts } from '@/infrastructure/sqlite/workspace/receipts.js'
import {
  decodeInput,
  decodeJson,
  encode,
  payloadColumn,
  safeError,
  storedData,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import { taskSchema } from '@/shared/schemas/workspace.js'
import {
  createTaskCommandSchema,
  type RenameTaskCommand,
  renameTaskCommandSchema,
  type SetTaskArchivedCommand,
  setTaskArchivedCommandSchema,
  taskCreationReceiptSchema,
  taskMutationReceiptSchema,
} from '@/shared/schemas/workspace-store.js'

const decodeCreateTask = decodeInput(createTaskCommandSchema, 'Task creation data is invalid')
const decodeRenameTask = decodeInput(renameTaskCommandSchema, 'Task rename data is invalid')
const decodeSetTaskArchived = decodeInput(setTaskArchivedCommandSchema, 'Task archive data is invalid')
// Revalidates a Task after an in-memory change; a failure stays unmapped (database-unavailable), as before.
const decodeTask = Schema.decodeEffect(taskSchema)

// Row schemas of this module's queries. Columns are aliased to camelCase in SQL so a row decodes straight into them.
// `json_extract` yields whatever the payload holds (null, a number or text); only the number 1 marks Coach.
const projectCoachRow = Schema.Struct({ coach: Schema.NullOr(Schema.Union([Schema.Number, Schema.String])) })
// `archived` has no CHECK constraint, so it is read as the stored number and compared, never coerced.
const archivableTaskRow = Schema.Struct({ archived: Schema.Number, payload: Schema.fromJsonString(taskSchema) })
// Descendant payloads are decoded only for the rows that change, so a stored row this command skips cannot fail it.
const descendantTaskRow = Schema.Struct({ id: Schema.String, archived: Schema.Number, payload: Schema.String })

export function makeTasks(ctx: WorkspaceStoreContext, deps: Pick<Receipts, 'lookupReceipt'>) {
  const { sql, guard } = ctx
  const { lookupReceipt } = deps

  const findProjectCoach = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: projectCoachRow,
    execute: projectId => sql`
      SELECT json_extract(payload, '$.isCoach') AS coach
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

  const createTask = (command: Parameters<WorkspaceStore['Service']['createTask']>[0]) =>
    guard(
      Effect.gen(function* () {
        yield* decodeCreateTask(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const commandId = command.commandId ?? `internal:createTask:${command.task.id}`
            const { key: commandKey, prior } = yield* lookupReceipt(commandId)
            if (prior[0]) {
              if (!matchesReceipt(String(prior[0].fingerprint), 'createTask', command))
                return yield* safeError('command-conflict', 'Command ID was already used with different input')
              return { ...(yield* decodeJson(taskCreationReceiptSchema)(String(prior[0].payload))), replayed: true }
            }
            const project = yield* findProjectCoach(command.task.projectId)
            if (Option.isNone(project)) return yield* safeError('not-found', 'Project does not exist')
            const { sideChat, ...task } = command.task
            if (project.value.coach === 1) {
              if (sideChat) return yield* safeError('membership-conflict', 'Coach chats cannot have side chats')
              const existing = yield* sql`SELECT 1 FROM workspace_task WHERE project_id = ${task.projectId} LIMIT 1`
              if (existing.length > 0)
                return yield* safeError('admission-conflict', 'Discard the current Coach chat before creating another')
            }
            yield* sql`INSERT INTO workspace_task (id, project_id, archived, side_chat, payload) VALUES (${task.id}, ${task.projectId}, 0, ${sideChat ? 1 : 0}, ${encode({ ...task, status: 'open', updatedAt: task.createdAt })})`
            yield* sql`INSERT INTO workspace_conversation (id, task_id, payload) VALUES (${command.conversation.id}, ${command.task.id}, ${encode({ ...command.conversation, taskId: command.task.id })})`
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
                !matchesReceipt(String(prior[0].fingerprint), 'renameTask', {
                  taskId: command.taskId,
                  title: command.title,
                })
              )
                return yield* safeError('command-conflict', 'Command ID was already used with different input')
              return { ...(yield* decodeJson(taskMutationReceiptSchema)(String(prior[0].payload))), replayed: true }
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
              if (!matchesReceipt(String(prior[0].fingerprint), 'setTaskArchived', fingerprintCommand))
                return yield* safeError('command-conflict', 'Command ID was already used with different input')
              return { ...(yield* decodeJson(taskMutationReceiptSchema)(String(prior[0].payload))), replayed: true }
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
