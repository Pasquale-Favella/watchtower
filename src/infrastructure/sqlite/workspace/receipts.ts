import { createHash } from 'node:crypto'

import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import {
  encode,
  safeError,
  storedData,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import type { CreateConversationForkCommand } from '@/shared/schemas/conversation-forks.js'
import { type AgentRun, DEFAULT_AGENT_ACCESS_MODE } from '@/shared/schemas/execution.js'
import {
  type CommandReceipt,
  commandReceiptSchema,
  type CreateDelegationCommand,
  type CreateTaskCommand,
  type RegisterCheckoutCommand,
  type RegisterProjectCommand,
  WORKSPACE_STORE_COMMAND_BYTE_CAPACITY,
} from '@/shared/schemas/workspace-store.js'

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

export const fingerprint = (value: unknown): string => {
  return createHash('sha256').update(canonical(value)).digest('hex')
}

const receiptServerFields = {
  registerProject: [],
  convertDirectoryProject: ['repository'],
  registerCheckout: [],
  createTask: [],
  createDelegation: [],
  createConversationFork: [],
  renameTask: ['updatedAt'],
  setTaskArchived: ['updatedAt'],
  beginRun: ['issuedAt', 'occurredAt', 'ownerEpoch', 'runId', 'provisionalAgentSessionId'],
  promoteFollowUp: ['issuedAt', 'occurredAt', 'ownerEpoch', 'runId', 'provisionalAgentSessionId'],
  enqueueFollowUp: ['issuedAt'],
  recordRequestResponse: ['issuedAt', 'occurredAt', 'ownerEpoch'],
  recordSteer: ['issuedAt', 'occurredAt', 'ownerEpoch'],
} as const

type ReceiptKind = keyof typeof receiptServerFields

export const receiptFingerprint = (kind: ReceiptKind, command: object): string => {
  const excluded: ReadonlyArray<string> = receiptServerFields[kind]
  let intent = Object.fromEntries(Object.entries(command).filter(([field]) => !excluded.includes(field)))
  if (kind === 'registerProject') {
    const registration = command as RegisterProjectCommand
    intent = {
      commandId: registration.commandId,
      project: {
        name: registration.project.name,
        ...(registration.project.repositoryIdentity === undefined
          ? {}
          : { repositoryIdentity: registration.project.repositoryIdentity }),
        ...(registration.project.isCoach ? { isCoach: true } : {}),
      },
      mainCheckout: { path: registration.mainCheckout.path },
    }
  } else if (kind === 'registerCheckout') {
    const registration = command as RegisterCheckoutCommand
    intent = {
      commandId: registration.commandId,
      checkout: {
        projectId: registration.checkout.projectId,
        path: registration.checkout.path,
        branch: registration.checkout.branch ?? null,
        ...(registration.checkout.scratchConversationId
          ? { scratchConversationId: registration.checkout.scratchConversationId }
          : {}),
      },
    }
  } else if (kind === 'createTask') {
    const creation = command as CreateTaskCommand
    intent = {
      commandId: creation.commandId,
      task: { projectId: creation.task.projectId, title: creation.task.title, description: creation.task.description },
      conversation: { title: creation.conversation.title },
      // An opening keeps its opener in the receipt, so a retry from another Run is a conflict, not a replay.
      ...(creation.openedBy
        ? {
            openedBy: {
              taskId: creation.openedBy.taskId,
              conversationId: creation.openedBy.conversationId,
              runId: creation.openedBy.runId,
            },
          }
        : {}),
    }
  } else if (kind === 'createDelegation') {
    // Retries keep the same identifiers and content, but the issue time and record timestamps differ.
    const delegation = command as CreateDelegationCommand
    const { record } = delegation
    intent = {
      commandId: delegation.commandId,
      parentRunId: delegation.parentRunId,
      parentTaskId: delegation.parentTaskId,
      parentConversationId: delegation.parentConversationId,
      task: {
        id: delegation.task.id,
        projectId: delegation.task.projectId,
        title: delegation.task.title,
        description: delegation.task.description,
      },
      conversation: { id: delegation.conversation.id, title: delegation.conversation.title },
      record: {
        id: record.id,
        childTaskId: record.childTaskId,
        childConversationId: record.childConversationId,
        childRunId: record.childRunId,
        checkoutId: record.checkoutId,
        depth: record.depth,
        title: record.title,
        driverId: record.driverId,
        connectionId: record.connectionId,
        modelId: record.modelId,
        modeId: record.modeId,
        accessMode: record.accessMode,
        accessModeRequested: record.accessModeRequested,
        isolation: record.isolation,
        wake: record.wake,
      },
    }
  } else if (kind === 'createConversationFork') {
    // A retry captures the source again, so only the chat and turn it forks identify the command.
    const creation = command as CreateConversationForkCommand
    intent = {
      commandId: creation.commandId,
      sourceConversationId: creation.fork.sourceConversationId,
      sourceRunId: creation.fork.sourceRunId,
    }
  }
  // An absent access mode means the default, so omitting the default keeps pre-migration receipts replayable.
  if (intent.accessMode === undefined || intent.accessMode === DEFAULT_AGENT_ACCESS_MODE) {
    intent = Object.fromEntries(Object.entries(intent).filter(([field]) => field !== 'accessMode'))
  }
  return `v2:${fingerprint({ kind, intent })}`
}

// SQLite text bindings normalize lone surrogates; JSON keeps distinct client command IDs losslessly.
export const receiptKey = (commandId: string): string => `command:${JSON.stringify(commandId)}`

export const matchesReceipt = (saved: string, kind: ReceiptKind, command: object): boolean =>
  saved === (saved.startsWith('v2:') ? receiptFingerprint(kind, command) : fingerprint(command))

export const validateCommandBytes = (command: unknown) =>
  Buffer.byteLength(encode(command), 'utf8') <= WORKSPACE_STORE_COMMAND_BYTE_CAPACITY
    ? Effect.void
    : Effect.fail(safeError('invalid-data', 'Workspace command exceeds the byte limit'))

// A stored receipt as the command modules read it back.
const receiptRow = Schema.Struct({
  commandId: Schema.String,
  fingerprint: Schema.String,
  payload: Schema.String,
  promotionPayload: Schema.NullOr(Schema.String),
})
type ReceiptRow = typeof receiptRow.Type

const decodeReceiptIdentity = Schema.decodeEffect(Schema.fromJsonString(Schema.Struct({ commandId: Schema.String })))
const decodeCommandReceipt = Schema.decodeEffect(Schema.fromJsonString(commandReceiptSchema))

export function makeReceipts(ctx: WorkspaceStoreContext) {
  const { sql } = ctx

  // A legacy receipt is keyed by the raw command ID, a current one by its encoded key.
  const findReceiptsByKeys = SqlSchema.findAll({
    Request: Schema.Struct({ key: Schema.String, legacyKey: Schema.String }),
    Result: receiptRow,
    execute: ({ key, legacyKey }) =>
      sql`SELECT command_id AS "commandId", fingerprint, payload, promotion_payload AS "promotionPayload" FROM workspace_command_receipt WHERE command_id IN (${key}, ${legacyKey})`,
  })

  const findReceiptsByKey = SqlSchema.findAll({
    Request: Schema.String,
    Result: receiptRow,
    execute: key =>
      sql`SELECT command_id AS "commandId", fingerprint, payload, promotion_payload AS "promotionPayload" FROM workspace_command_receipt WHERE command_id = ${key}`,
  })

  const lookupReceipt = Effect.fnUntraced(function* (commandId: string) {
    const baseKey = receiptKey(commandId)
    let rows = yield* findReceiptsByKeys({ key: baseKey, legacyKey: commandId }).pipe(storedData)
    let key = baseKey
    let suffix = 0
    while (true) {
      for (const row of rows) {
        const identity = yield* decodeReceiptIdentity(row.payload).pipe(storedData)
        if (identity.commandId === commandId) return { key: row.commandId, prior: [row] as ReadonlyArray<ReceiptRow> }
      }
      if (!rows.some(row => row.commandId === key)) return { key, prior: [] as ReadonlyArray<ReceiptRow> }
      // A legacy raw ID can equal a new encoded key; keep both commands independently addressable.
      key = `${baseKey}:${++suffix}`
      rows = yield* findReceiptsByKey(key).pipe(storedData)
    }
  })

  const replayReceipt = Effect.fnUntraced(function* (kind: ReceiptKind, command: { readonly commandId: string }) {
    const { prior } = yield* lookupReceipt(command.commandId)
    if (!prior[0]) return undefined
    if (!matchesReceipt(prior[0].fingerprint, kind, command))
      return yield* Effect.fail(safeError('command-conflict', 'Command ID was already used with different input'))
    const receipt = yield* decodeCommandReceipt(prior[0].payload).pipe(storedData)
    return { ...receipt, replayed: true }
  })

  const saveReceipt = Effect.fnUntraced(function* (
    kind: ReceiptKind,
    command: {
      readonly commandId: string
      readonly runId: AgentRun['id']
      readonly issuedAt: string
    },
  ) {
    const receipt: CommandReceipt = {
      commandId: command.commandId,
      runId: command.runId,
      acceptedAt: command.issuedAt,
      replayed: false,
    }
    const { key: commandKey } = yield* lookupReceipt(command.commandId)
    yield* sql`INSERT INTO workspace_command_receipt (command_id, fingerprint, payload) VALUES (${commandKey}, ${receiptFingerprint(kind, command)}, ${encode(receipt)})`
    return receipt
  })

  return { lookupReceipt, replayReceipt, saveReceipt }
}

export type Receipts = ReturnType<typeof makeReceipts>
