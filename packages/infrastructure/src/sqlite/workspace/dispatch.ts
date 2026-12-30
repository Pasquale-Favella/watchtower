import {
  completeAgentGoalTurn,
  startAgentGoalTurn,
  transitionAgentRun,
} from '@watchtower/core/domain/execution/lifecycle'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import {
  agentAccessModeSchema,
  agentConfigValuesSchema,
  type AgentDriverEvent,
  type AgentRun,
  agentRunSchema,
  type AgentRunStatus,
  DEFAULT_AGENT_ACCESS_MODE,
} from '@watchtower/shared/schemas/execution'
import { promptAttachmentsSchema } from '@watchtower/shared/schemas/prompt-context'
import { agentSessionIdSchema, projectIdSchema, workspaceCheckoutSchema } from '@watchtower/shared/schemas/workspace'
import {
  type BeginRunCommand,
  beginRunCommandSchema,
  type CommandReceipt,
  type DispatchClaim,
  dispatchFailureCommandSchema,
  nativeSessionBindingSchema,
  recordConversationHandoffCommandSchema,
  recordDriverEventCommandSchema,
  requestResponseIntentSchema,
  workspaceExecutionEventSchema,
} from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import type { Delegations } from './delegations.js'
import type { DispatchOwnership } from './dispatch-ownership.js'
import {
  appendEvent,
  decodeEventData,
  decodeEventRow,
  decodeRun,
  decodeWorkerEpoch,
  executionEventRow,
  persistRun,
  storedEventError,
  transition,
} from './execution-records.js'
import type { Projects } from './projects.js'
import { fingerprint, matchesReceipt, receiptFingerprint, type Receipts } from './receipts.js'
import type { SideChats } from './side-chats.js'
import {
  decodeInput,
  decodeJson,
  encode,
  orInvalidData,
  payloadColumn,
  safeError,
  storedData,
  timestampSchema,
  type WorkspaceStoreContext,
} from './store-support.js'

// Payload columns validated after membership checks stay JSON text and are decoded where the checks expect.
const beginMembershipRow = Schema.Struct({
  taskProject: Schema.String,
  archived: Schema.Number,
  conversationTask: Schema.String,
  checkoutProject: Schema.String,
  mayUseFolder: Schema.BooleanFromBit,
})
const sessionContextRow = Schema.Struct({
  taskId: Schema.String,
  conversationId: Schema.String,
  checkoutId: Schema.String,
  generation: Schema.Number,
})
const knownSessionRow = Schema.Struct({ id: Schema.String, ...sessionContextRow.fields })
const boundSessionRow = Schema.Struct({
  ...knownSessionRow.fields,
  driverId: Schema.String,
  connectionId: Schema.String,
})
const workerEpochsRow = Schema.Struct({
  retiredEpoch: Schema.NullOr(Schema.String),
  allocatedEpoch: Schema.NullOr(Schema.String),
})
const claimIntentRow = Schema.Struct({
  taskId: Schema.String,
  provisionalSessionId: Schema.String,
  conversationId: Schema.String,
  driverId: Schema.String,
  connectionId: Schema.String,
  checkoutId: Schema.String,
  generation: Schema.Number,
  prompt: Schema.String,
  modelId: Schema.NullOr(Schema.String),
  modeId: Schema.NullOr(Schema.String),
  requestedNativeSessionId: Schema.NullOr(Schema.String),
  state: Schema.String,
  attachments: Schema.String,
  accessMode: Schema.String,
  configValues: Schema.String,
  runPayload: Schema.String,
  runTaskId: Schema.String,
  runCheckoutId: Schema.String,
  runGeneration: Schema.Number,
  projectId: Schema.String,
  archived: Schema.Number,
  checkoutProjectId: Schema.String,
  checkoutPayload: Schema.String,
})
const intentGenerationRow = Schema.Struct({ generation: Schema.Number })
const acknowledgedIntentRow = Schema.Struct({
  state: Schema.String,
  ownerEpoch: Schema.NullOr(Schema.Number),
  nativeSessionId: Schema.NullOr(Schema.String),
  nativeTurnId: Schema.NullOr(Schema.String),
})
const failingIntentRow = Schema.Struct({
  state: Schema.String,
  ownerEpoch: Schema.NullOr(Schema.Number),
  runPayload: Schema.String,
})
const driverEventIdentityRow = Schema.Struct({ fingerprint: Schema.String, sequence: Schema.Number })
const stateRow = Schema.Struct({ state: Schema.String })
const savedReceiptSchema = Schema.Struct({
  commandId: Schema.String,
  runId: Schema.String,
  acceptedAt: Schema.String,
  replayed: Schema.Boolean,
})
const nativeSessionKey = Schema.Struct({
  driverId: Schema.String,
  connectionId: Schema.String,
  nativeSessionId: Schema.String,
})
const requestKey = Schema.Struct({ runId: Schema.String, requestId: Schema.String })

const decodeBeginRun = decodeInput(beginRunCommandSchema, 'Run command data is invalid')
const decodeNativeSessionBinding = decodeInput(nativeSessionBindingSchema, 'Native session binding is invalid')
const decodeDriverEventCommand = decodeInput(recordDriverEventCommandSchema, 'Driver event command is invalid')
const decodeHandoffCommand = decodeInput(
  recordConversationHandoffCommandSchema,
  'Conversation handoff metadata is invalid',
)
const decodeDispatchFailure = decodeInput(dispatchFailureCommandSchema, 'Dispatch failure command is invalid')
const decodeStoredAccessMode = decodeInput(agentAccessModeSchema, 'Stored access mode failed validation')
const decodeCommittedDriverEvent = decodeInput(
  workspaceExecutionEventSchema,
  'Committed driver event failed validation',
)
const decodeProjectId = Schema.decodeEffect(projectIdSchema)
const decodeAgentSessionId = Schema.decodeEffect(agentSessionIdSchema)
const decodeTimestamp = Schema.decodeEffect(timestampSchema)

export function makeDispatch(
  ctx: WorkspaceStoreContext,
  deps: Pick<Receipts, 'lookupReceipt'> &
    Pick<Projects, 'checkCheckoutAdmission'> &
    Pick<Delegations, 'syncDelegationLiveState'> &
    Pick<DispatchOwnership, 'loadOwnedDispatch' | 'readRetiredEpoch'> &
    Pick<SideChats, 'releaseSideChatBringBacks'>,
) {
  const { sql, guard } = ctx
  const {
    lookupReceipt,
    checkCheckoutAdmission,
    syncDelegationLiveState,
    loadOwnedDispatch,
    readRetiredEpoch,
    releaseSideChatBringBacks,
  } = deps

  const findBeginMembership = SqlSchema.findOneOption({
    Request: Schema.Struct({ taskId: Schema.String, conversationId: Schema.String, checkoutId: Schema.String }),
    Result: beginMembershipRow,
    execute: ({ taskId, conversationId, checkoutId }) => sql`
        SELECT t.project_id AS "taskProject", t.archived, c.task_id AS "conversationTask",
          w.project_id AS "checkoutProject",
          CASE
            WHEN json_extract(w.payload, '$.scratchConversationId') IS NULL THEN 1
            WHEN json_extract(w.payload, '$.scratchConversationId') = c.id THEN 1
            WHEN json_extract(c.payload, '$.inheritedCheckoutId') = w.id AND (
              t.side_chat = 1
              OR EXISTS (
                SELECT 1 FROM workspace_chat_opening o
                JOIN workspace_agent_run r ON r.id = o.opener_run_id
                WHERE o.opened_task_id = t.id AND o.opened_conversation_id = c.id AND r.checkout_id = w.id
              )
              OR EXISTS (
                SELECT 1 FROM workspace_conversation_fork f
                JOIN workspace_dispatch_intent i
                  ON i.run_id = f.source_run_id AND i.conversation_id = f.source_conversation_id
                WHERE f.task_id = t.id AND f.conversation_id = c.id AND i.checkout_id = w.id
              )
            ) THEN 1
            WHEN EXISTS (
              SELECT 1 FROM workspace_delegation d
              JOIN workspace_agent_run r ON r.id = d.parent_run_id
              WHERE d.child_task_id = t.id AND d.child_conversation_id = c.id AND r.checkout_id = w.id
                AND json_extract(d.payload, '$.isolation') = 'shared'
                AND json_extract(d.payload, '$.checkoutId') = w.id
            ) THEN 1
            ELSE 0
          END AS "mayUseFolder"
        FROM workspace_task t
        JOIN workspace_conversation c ON c.id = ${conversationId}
        JOIN workspace_checkout w ON w.id = ${checkoutId}
        WHERE t.id = ${taskId}
      `,
  })

  const findSessionContext = SqlSchema.findOneOption({
    Request: nativeSessionKey,
    Result: sessionContextRow,
    execute: ({ driverId, connectionId, nativeSessionId }) => sql`
        SELECT task_id AS "taskId", conversation_id AS "conversationId", checkout_id AS "checkoutId", generation
        FROM workspace_agent_session
        WHERE driver_id = ${driverId} AND connection_id = ${connectionId}
          AND native_session_id = ${nativeSessionId}
      `,
  })

  const findRetrySource = SqlSchema.findOneOption({
    Request: Schema.Struct({ runId: Schema.String, taskId: Schema.String }),
    Result: payloadColumn(agentRunSchema),
    execute: ({ runId, taskId }) =>
      sql`SELECT payload FROM workspace_agent_run WHERE id = ${runId} AND task_id = ${taskId}`,
  })

  const findWorkerEpochs = SqlSchema.findOneOption({
    Request: Schema.Void,
    Result: workerEpochsRow,
    execute: () =>
      sql`SELECT CAST(retired_epoch AS TEXT) AS "retiredEpoch", CAST(allocated_epoch AS TEXT) AS "allocatedEpoch" FROM workspace_worker_epoch WHERE singleton = 1`,
  })

  const findClaimIntent = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: claimIntentRow,
    execute: runId => sql`
              SELECT i.task_id AS "taskId", i.provisional_session_id AS "provisionalSessionId",
                i.conversation_id AS "conversationId", i.driver_id AS "driverId", i.connection_id AS "connectionId",
                i.checkout_id AS "checkoutId", i.generation, i.prompt, i.model_id AS "modelId", i.mode_id AS "modeId",
                i.requested_native_session_id AS "requestedNativeSessionId", i.state, i.attachments,
                i.access_mode AS "accessMode", i.config_values AS "configValues",
                r.payload AS "runPayload", r.task_id AS "runTaskId",
                r.checkout_id AS "runCheckoutId", r.generation AS "runGeneration",
                t.project_id AS "projectId", t.archived,
                c.project_id AS "checkoutProjectId", c.payload AS "checkoutPayload"
              FROM workspace_dispatch_intent i
              JOIN workspace_agent_run r ON r.id = i.run_id
              JOIN workspace_task t ON t.id = r.task_id
              JOIN workspace_checkout c ON c.id = r.checkout_id
              WHERE i.run_id = ${runId}
            `,
  })

  const findKnownSession = SqlSchema.findOneOption({
    Request: nativeSessionKey,
    Result: knownSessionRow,
    execute: ({ driverId, connectionId, nativeSessionId }) =>
      sql`SELECT id, task_id AS "taskId", conversation_id AS "conversationId", checkout_id AS "checkoutId", generation FROM workspace_agent_session WHERE driver_id = ${driverId} AND connection_id = ${connectionId} AND native_session_id = ${nativeSessionId}`,
  })

  const findBoundSession = SqlSchema.findOneOption({
    Request: nativeSessionKey,
    Result: boundSessionRow,
    execute: ({ driverId, connectionId, nativeSessionId }) => sql`
      SELECT id, task_id AS "taskId", conversation_id AS "conversationId", checkout_id AS "checkoutId", generation,
        driver_id AS "driverId", connection_id AS "connectionId"
      FROM workspace_agent_session
      WHERE driver_id = ${driverId} AND connection_id = ${connectionId}
        AND native_session_id = ${nativeSessionId}
    `,
  })

  const findIntentGeneration = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: intentGenerationRow,
    execute: runId => sql`SELECT generation FROM workspace_dispatch_intent WHERE run_id = ${runId}`,
  })

  const findAcknowledgedIntent = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: acknowledgedIntentRow,
    execute: runId => sql`
              SELECT state, owner_epoch AS "ownerEpoch", native_session_id AS "nativeSessionId",
                native_turn_id AS "nativeTurnId"
              FROM workspace_dispatch_intent WHERE run_id = ${runId}
            `,
  })

  const findDriverEventIdentity = SqlSchema.findOneOption({
    Request: Schema.Struct({ runId: Schema.String, eventId: Schema.String }),
    Result: driverEventIdentityRow,
    execute: ({ runId, eventId }) => sql`
              SELECT fingerprint, sequence FROM workspace_driver_event_identity
              WHERE run_id = ${runId} AND event_id = ${eventId}
            `,
  })

  const findEvent = SqlSchema.findOneOption({
    Request: Schema.Number,
    Result: executionEventRow,
    execute: sequence => sql`
                SELECT sequence, schema_version AS "schemaVersion", kind, run_id AS "runId", task_id AS "taskId",
                  generation, occurred_at AS "occurredAt", payload
                FROM workspace_execution_event WHERE sequence = ${sequence}
              `,
  })

  const findHandoffEvent = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: executionEventRow,
    execute: runId => sql`
              SELECT sequence, schema_version AS "schemaVersion", kind, run_id AS "runId", task_id AS "taskId",
                generation, occurred_at AS "occurredAt", payload
              FROM workspace_execution_event WHERE run_id = ${runId} AND kind = 'contextHandoff'
              ORDER BY sequence LIMIT 1
            `,
  })

  const findRequestState = SqlSchema.findOneOption({
    Request: requestKey,
    Result: stateRow,
    execute: ({ runId, requestId }) => sql`
                SELECT state FROM workspace_driver_request_state
                WHERE run_id = ${runId} AND request_id = ${requestId}
              `,
  })

  const findResponseIntent = SqlSchema.findOneOption({
    Request: requestKey,
    Result: payloadColumn(requestResponseIntentSchema),
    execute: ({ runId, requestId }) =>
      sql`SELECT payload FROM workspace_request_response_intent WHERE run_id = ${runId} AND request_id = ${requestId}`,
  })

  const findFailingIntent = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: failingIntentRow,
    execute: runId => sql`
              SELECT i.state, i.owner_epoch AS "ownerEpoch", r.payload AS "runPayload"
              FROM workspace_dispatch_intent i
              JOIN workspace_agent_run r ON r.id = i.run_id
              WHERE i.run_id = ${runId}
            `,
  })

  const loadEvent = (sequence: number) => findEvent(sequence).pipe(orInvalidData(storedEventError))

  const beginRun = (command: BeginRunCommand) =>
    guard(
      Effect.gen(function* () {
        yield* decodeBeginRun(command)
        const receipt = yield* sql.withTransaction(
          Effect.gen(function* () {
            const commandFingerprint = receiptFingerprint('beginRun', command)
            const { key: commandKey, prior } = yield* lookupReceipt(command.commandId)
            if (prior[0]) {
              if (!matchesReceipt(prior[0].fingerprint, 'beginRun', command))
                return yield* Effect.fail(
                  safeError('command-conflict', 'Command ID was already used with different input'),
                )
              const saved = yield* decodeJson(savedReceiptSchema)(prior[0].payload)
              return { ...saved, replayed: true } as CommandReceipt
            }

            const found = yield* findBeginMembership({
              taskId: command.taskId,
              conversationId: command.conversationId,
              checkoutId: command.checkoutId,
            })
            if (Option.isNone(found))
              return yield* Effect.fail(safeError('not-found', 'Task, Conversation or checkout does not exist'))
            const membership = found.value
            if (
              membership.archived ||
              membership.conversationTask !== command.taskId ||
              membership.taskProject !== membership.checkoutProject
            ) {
              return yield* Effect.fail(
                safeError(
                  'membership-conflict',
                  'Task, Conversation and checkout must belong to the same active Project',
                ),
              )
            }

            if (!membership.mayUseFolder)
              return yield* safeError('membership-conflict', 'Chat folder belongs to another Conversation')

            if (command.nativeSessionId) {
              const knownSession = yield* findSessionContext({
                driverId: command.driverId,
                connectionId: command.connectionId,
                nativeSessionId: command.nativeSessionId,
              })
              if (
                Option.isSome(knownSession) &&
                (knownSession.value.taskId !== command.taskId ||
                  knownSession.value.conversationId !== command.conversationId ||
                  knownSession.value.checkoutId !== command.checkoutId ||
                  knownSession.value.generation !== command.generation)
              ) {
                return yield* Effect.fail(
                  safeError('membership-conflict', 'Native session identity belongs to another execution context'),
                )
              }
            }

            yield* checkCheckoutAdmission(command.checkoutId)
            // Unresolved outcomes keep their checkout and session fence. Active turns fence the whole Conversation.
            const sessionRuns = yield* sql`
        SELECT r.id FROM workspace_agent_run r
        JOIN workspace_dispatch_intent i ON i.run_id = r.id
        WHERE ((i.conversation_id = ${command.conversationId}
            AND (i.checkout_id = ${command.checkoutId} OR r.status NOT IN ('uncertain', 'recoveryRequired')))
          OR r.session_id = ${command.provisionalAgentSessionId}
          OR i.provisional_session_id = ${command.provisionalAgentSessionId})
          AND r.status IN ('queued', 'starting', 'running', 'awaitingInput', 'interruptRequested', 'uncertain', 'recoveryRequired')
          AND i.state NOT IN ('settled', 'failed')
        LIMIT 1
      `
            if (sessionRuns.length > 0)
              return yield* Effect.fail(
                safeError('admission-conflict', 'Conversation or Agent Session already has an active turn'),
              )

            const previous = command.retryOfRunId
              ? yield* findRetrySource({ runId: command.retryOfRunId, taskId: command.taskId }).pipe(storedData)
              : Option.none()
            if (command.retryOfRunId && Option.isNone(previous))
              return yield* Effect.fail(safeError('not-found', 'Retry source Run does not exist for this Task'))
            let attempt = 1
            if (Option.isSome(previous)) {
              const previousRun = previous.value.payload
              if (!['failed', 'interrupted', 'uncertain', 'recoveryRequired'].includes(previousRun.status))
                return yield* Effect.fail(
                  safeError('invalid-transition', 'Only a terminal unsuccessful Run can be retried'),
                )
              attempt = previousRun.attempt + 1
            }
            const run: AgentRun = {
              id: command.runId,
              taskId: command.taskId,
              sessionId: null,
              attempt,
              retryOfRunId: command.retryOfRunId ?? null,
              generation: command.generation,
              status: 'queued',
              submittedAt: command.issuedAt,
              startedAt: null,
              finishedAt: null,
              nativeTurnId: null,
              failure: null,
            }
            yield* sql`INSERT INTO workspace_agent_run (id, task_id, checkout_id, generation, status, submitted_at, payload) VALUES (${run.id}, ${run.taskId}, ${command.checkoutId}, ${run.generation}, 'queued', ${run.submittedAt}, ${encode(run)})`
            yield* sql`INSERT INTO workspace_message (id, run_id, conversation_id, role, content, created_at, origin, delegation_id, chat_sender, director) VALUES (${`user:${run.id}`}, ${run.id}, ${command.conversationId}, 'user', ${command.prompt}, ${command.issuedAt}, ${command.origin ?? 'user'}, ${command.delegationId ?? null}, ${command.origin === 'chat' && command.chatSender ? encode(command.chatSender) : null}, ${command.origin === 'director' && command.director ? encode(command.director) : null})`
            yield* sql`INSERT INTO workspace_dispatch_intent (run_id, task_id, provisional_session_id, conversation_id, driver_id, connection_id, checkout_id, generation, prompt, model_id, mode_id, access_mode, requested_native_session_id, state) VALUES (${run.id}, ${command.taskId}, ${command.provisionalAgentSessionId}, ${command.conversationId}, ${command.driverId}, ${command.connectionId}, ${command.checkoutId}, ${command.generation}, ${command.prompt}, ${command.modelId ?? null}, ${command.modeId ?? null}, ${command.accessMode ?? DEFAULT_AGENT_ACCESS_MODE}, ${command.nativeSessionId ?? null}, 'pending')`
            yield* sql`UPDATE workspace_dispatch_intent SET attachments = ${encode(command.attachments ?? [])}, config_values = ${encode(command.configValues ?? {})} WHERE run_id = ${run.id}`
            yield* sql`UPDATE workspace_message SET attachments = ${encode(command.attachments ?? [])} WHERE run_id = ${run.id}`
            yield* appendEvent(run, 'runQueued', command.issuedAt, {
              conversationId: command.conversationId,
              commandId: command.commandId,
            })
            const result: CommandReceipt = {
              commandId: command.commandId,
              runId: run.id,
              acceptedAt: command.issuedAt,
              replayed: false,
            }
            yield* sql`INSERT INTO workspace_command_receipt (command_id, fingerprint, payload) VALUES (${commandKey}, ${commandFingerprint}, ${encode(result)})`
            return result
          }),
        )
        return receipt
      }),
    )

  const claimDispatch = (
    runId: Parameters<WorkspaceStore['Service']['claimDispatch']>[0],
    ownerEpoch: number,
    claimedAt: string,
  ) =>
    guard(
      Effect.gen(function* () {
        yield* decodeWorkerEpoch(ownerEpoch)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const worker = Option.getOrUndefined(
              yield* findWorkerEpochs(undefined).pipe(orInvalidData('Stored workspace owner epoch is invalid')),
            )
            const retiredEpoch = Number(worker?.retiredEpoch)
            const allocatedEpoch = Number(worker?.allocatedEpoch)
            if (
              !Number.isSafeInteger(retiredEpoch) ||
              retiredEpoch < 0 ||
              !Number.isSafeInteger(allocatedEpoch) ||
              allocatedEpoch < 0
            )
              return yield* Effect.fail(safeError('invalid-data', 'Stored workspace owner epoch is invalid'))
            // Caller-owned epochs are accepted only by databases that have never allocated one here.
            if (ownerEpoch <= retiredEpoch || (allocatedEpoch > 0 && ownerEpoch !== allocatedEpoch))
              return yield* Effect.fail(safeError('stale-epoch', 'Worker epoch has already been retired'))
            const found = yield* findClaimIntent(runId)
            if (Option.isNone(found))
              return yield* Effect.fail(safeError('not-found', 'Dispatch intent does not exist'))
            const intent = found.value
            if (intent.state !== 'pending')
              return yield* Effect.fail(safeError('admission-conflict', 'Dispatch intent is not pending'))
            const current = yield* decodeRun(intent.runPayload)
            if (
              intent.taskId !== intent.runTaskId ||
              intent.checkoutId !== intent.runCheckoutId ||
              intent.generation !== intent.runGeneration ||
              current.generation !== intent.generation ||
              intent.archived ||
              intent.projectId !== intent.checkoutProjectId
            ) {
              return yield* Effect.fail(
                safeError('membership-conflict', 'Dispatch Task and checkout membership is inconsistent'),
              )
            }
            const checkout = yield* decodeJson(workspaceCheckoutSchema)(intent.checkoutPayload)
            const projectId = yield* decodeProjectId(intent.projectId).pipe(
              orInvalidData('Stored project identity failed validation'),
            )
            if (checkout.id !== intent.checkoutId || checkout.projectId !== projectId)
              return yield* Effect.fail(
                safeError('membership-conflict', 'Dispatch checkout payload does not match stored membership'),
              )
            yield* checkCheckoutAdmission(checkout.id)
            const accessMode = yield* decodeStoredAccessMode(intent.accessMode)
            const knownSession = intent.requestedNativeSessionId
              ? Option.getOrUndefined(
                  yield* findKnownSession({
                    driverId: intent.driverId,
                    connectionId: intent.connectionId,
                    nativeSessionId: intent.requestedNativeSessionId,
                  }),
                )
              : undefined
            if (
              knownSession &&
              (knownSession.taskId !== intent.taskId ||
                knownSession.conversationId !== intent.conversationId ||
                knownSession.checkoutId !== intent.checkoutId ||
                knownSession.generation !== intent.generation)
            )
              return yield* Effect.fail(
                safeError('membership-conflict', 'Native session does not match the claimed context'),
              )
            const agentSessionId = knownSession
              ? yield* decodeAgentSessionId(knownSession.id).pipe(
                  orInvalidData('Stored native session identity is invalid'),
                )
              : undefined
            const run = yield* transition(current, 'starting', claimedAt)
            yield* sql`UPDATE workspace_dispatch_intent SET state = 'claimed', owner_epoch = ${ownerEpoch} WHERE run_id = ${runId} AND state = 'pending'`
            yield* persistRun(run)
            yield* syncDelegationLiveState(run)
            yield* appendEvent(run, 'dispatchClaimed', claimedAt, { ownerEpoch })
            return {
              runId,
              projectId,
              taskId: intent.taskId,
              conversationId: intent.conversationId,
              ownerEpoch,
              provisionalAgentSessionId: intent.provisionalSessionId,
              ...(agentSessionId ? { agentSessionId } : {}),
              driverId: intent.driverId,
              connectionId: intent.connectionId,
              checkoutId: intent.checkoutId,
              workspacePath: checkout.path,
              generation: intent.generation,
              prompt: intent.prompt,
              attachments: yield* decodeJson(promptAttachmentsSchema)(intent.attachments),
              modelId: intent.modelId,
              modeId: intent.modeId,
              configValues: yield* decodeJson(agentConfigValuesSchema)(intent.configValues),
              accessMode,
              nativeSessionId: intent.requestedNativeSessionId,
            } as DispatchClaim
          }),
        )
      }),
    )

  const associateNativeSession = Effect.fnUntraced(function* (
    runId: Parameters<WorkspaceStore['Service']['bindNativeSession']>[0],
    binding: Parameters<WorkspaceStore['Service']['bindNativeSession']>[1],
  ) {
    yield* decodeNativeSessionBinding(binding)
    const { row, run } = yield* loadOwnedDispatch(runId, binding.ownerEpoch)
    if (row.state !== 'claimed' && row.state !== 'accepted')
      return yield* Effect.fail(safeError('invalid-transition', 'Native session cannot bind to this dispatch'))
    if (binding.generation !== run.generation || binding.generation !== row.generation)
      return yield* Effect.fail(safeError('membership-conflict', 'Native session generation does not match the Run'))
    if (row.requestedNativeSessionId && row.requestedNativeSessionId !== binding.nativeSessionId)
      return yield* Effect.fail(safeError('membership-conflict', 'Native session does not match the requested session'))
    if (row.nativeSessionId && row.nativeSessionId !== binding.nativeSessionId)
      return yield* Effect.fail(safeError('membership-conflict', 'Native session identity changed during binding'))

    const existing = yield* findBoundSession({
      driverId: row.driverId,
      connectionId: row.connectionId,
      nativeSessionId: binding.nativeSessionId,
    })
    let sessionId = row.provisionalSessionId
    if (Option.isSome(existing)) {
      const session = existing.value
      if (
        session.taskId !== row.taskId ||
        session.conversationId !== row.conversationId ||
        session.checkoutId !== row.checkoutId ||
        session.generation !== row.generation ||
        session.driverId !== row.driverId ||
        session.connectionId !== row.connectionId
      ) {
        return yield* Effect.fail(
          safeError('membership-conflict', 'Native session identity belongs to another execution context'),
        )
      }
      sessionId = session.id
    } else {
      yield* sql`INSERT INTO workspace_agent_session (id, task_id, conversation_id, checkout_id, generation, driver_id, connection_id, native_session_id, status) VALUES (${row.provisionalSessionId}, ${row.taskId}, ${row.conversationId}, ${row.checkoutId}, ${row.generation}, ${row.driverId}, ${row.connectionId}, ${binding.nativeSessionId}, 'active')`
    }
    if (run.sessionId && run.sessionId !== sessionId)
      return yield* Effect.fail(safeError('membership-conflict', 'Agent Session changed during native session binding'))
    if (binding.capabilities)
      yield* sql`UPDATE workspace_agent_session SET capabilities = ${encode(binding.capabilities)} WHERE id = ${sessionId}`
    if (binding.configValues)
      yield* sql`UPDATE workspace_dispatch_intent SET config_values = ${encode(binding.configValues)} WHERE run_id = ${runId}`
    if (!run.sessionId) {
      const associatedRun = { ...run, sessionId: sessionId as AgentRun['sessionId'] }
      yield* sql`UPDATE workspace_agent_run SET session_id = ${sessionId}, payload = ${encode(associatedRun)} WHERE id = ${runId}`
    }
    if (!row.nativeSessionId)
      yield* sql`UPDATE workspace_dispatch_intent SET native_session_id = ${binding.nativeSessionId} WHERE run_id = ${runId}`
    return { row, run: run.sessionId ? run : { ...run, sessionId: sessionId as AgentRun['sessionId'] }, sessionId }
  })

  const bindNativeSession = (
    runId: Parameters<WorkspaceStore['Service']['bindNativeSession']>[0],
    binding: Parameters<WorkspaceStore['Service']['bindNativeSession']>[1],
  ) =>
    guard(
      Effect.gen(function* () {
        return yield* sql.withTransaction(associateNativeSession(runId, binding).pipe(Effect.asVoid))
      }),
    )

  const acknowledgeDispatch = (
    runId: Parameters<WorkspaceStore['Service']['acknowledgeDispatch']>[0],
    acknowledgement: Parameters<WorkspaceStore['Service']['acknowledgeDispatch']>[1],
  ) =>
    guard(
      Effect.gen(function* () {
        yield* decodeWorkerEpoch(acknowledgement.ownerEpoch)
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const intentGeneration = yield* findIntentGeneration(runId)
            const found = yield* findAcknowledgedIntent(runId)
            if (Option.isNone(found))
              return yield* Effect.fail(safeError('not-found', 'Dispatch intent does not exist'))
            const prior = found.value
            if (
              prior.state === 'settled' &&
              prior.ownerEpoch === acknowledgement.ownerEpoch &&
              prior.nativeSessionId === acknowledgement.nativeSessionId &&
              prior.nativeTurnId === (acknowledgement.nativeTurnId ?? null)
            )
              return
            const binding = {
              ownerEpoch: acknowledgement.ownerEpoch,
              nativeSessionId: acknowledgement.nativeSessionId,
              generation: Number(Option.getOrUndefined(intentGeneration)?.generation),
              recordedAt: acknowledgement.acknowledgedAt,
            }
            const associated = yield* associateNativeSession(runId, binding)
            if (associated.row.state === 'accepted') {
              const acceptedTurnId = associated.row.nativeTurnId
              if (acceptedTurnId === (acknowledgement.nativeTurnId ?? null)) return
              return yield* Effect.fail(
                safeError('membership-conflict', 'Native acknowledgement changed after acceptance'),
              )
            }
            const current = associated.run
            if (
              (current.nativeTurnId &&
                acknowledgement.nativeTurnId &&
                current.nativeTurnId !== acknowledgement.nativeTurnId) ||
              (associated.row.nativeTurnId &&
                acknowledgement.nativeTurnId &&
                associated.row.nativeTurnId !== acknowledgement.nativeTurnId)
            )
              return yield* Effect.fail(
                safeError('membership-conflict', 'Native turn identity changed during acknowledgement'),
              )
            const nativeTurnId = acknowledgement.nativeTurnId ?? current.nativeTurnId ?? null
            let startedRun: AgentRun
            if (current.status === 'starting') {
              startedRun = yield* transition(current, 'running', acknowledgement.acknowledgedAt, { nativeTurnId })
            } else if (current.status === 'interruptRequested' && !current.startedAt) {
              const started = yield* transition(
                { ...current, status: 'starting' },
                'running',
                acknowledgement.acknowledgedAt,
                { nativeTurnId },
              )
              startedRun = { ...started, status: 'interruptRequested' }
            } else if (
              current.status === 'running' ||
              current.status === 'awaitingInput' ||
              current.status === 'interruptRequested'
            ) {
              startedRun = { ...current, nativeTurnId }
            } else {
              return yield* Effect.fail(
                safeError('invalid-transition', 'Native acknowledgement is not valid for this Run'),
              )
            }
            yield* persistRun(startedRun)
            yield* sql`UPDATE workspace_dispatch_intent SET state = 'accepted', native_turn_id = ${nativeTurnId} WHERE run_id = ${runId}`
            yield* appendEvent(startedRun, 'runStarted', acknowledgement.acknowledgedAt, { nativeTurnId })
          }),
        )
      }),
    )

  const recordDriverEvent = (
    runId: Parameters<WorkspaceStore['Service']['recordDriverEvent']>[0],
    command: Parameters<WorkspaceStore['Service']['recordDriverEvent']>[1],
  ) =>
    guard(
      Effect.gen(function* () {
        yield* decodeDriverEventCommand(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { row, run } = yield* loadOwnedDispatch(runId, command.ownerEpoch, true)
            if (command.generation !== run.generation || command.generation !== row.generation)
              return yield* Effect.fail(
                safeError('membership-conflict', 'Driver event generation does not match the Run'),
              )

            const eventFingerprint = fingerprint(command)
            const prior = yield* findDriverEventIdentity({ runId, eventId: command.eventId })
            if (Option.isSome(prior)) {
              if (prior.value.fingerprint !== eventFingerprint)
                return yield* Effect.fail(
                  safeError('command-conflict', 'Driver event ID was already used with different input'),
                )
              const saved = yield* loadEvent(prior.value.sequence)
              if (Option.isNone(saved))
                return yield* Effect.fail(safeError('invalid-data', 'Committed driver event is missing'))
              return yield* decodeEventRow(saved.value)
            }
            const boundButUnaccepted = row.state === 'claimed' && row.nativeSessionId !== null
            if (row.state !== 'accepted' && !boundButUnaccepted) {
              if (run.status === 'completed' || run.status === 'failed' || run.status === 'interrupted')
                return yield* Effect.fail(
                  safeError('invalid-transition', 'Terminal Run cannot accept another driver event'),
                )
              return yield* Effect.fail(safeError('stale-epoch', 'Driver event dispatch is no longer accepted'))
            }

            const event = command.event as AgentDriverEvent
            if (
              (event.kind === 'goalUpdated' ||
                event.kind === 'goalTurnStarted' ||
                event.kind === 'goalTurnCompleted') &&
              (event.nativeSessionId !== row.sessionNativeSessionId || event.generation !== run.generation)
            ) {
              return yield* Effect.fail(
                safeError('membership-conflict', 'Native goal event does not match the Run session and generation'),
              )
            }
            if (
              row.state === 'claimed' &&
              (event.kind === 'turnCompleted' || event.kind === 'turnInterrupted' || event.kind === 'turnFailed')
            )
              return yield* Effect.fail(
                safeError('invalid-transition', 'Terminal driver event arrived before native submission was accepted'),
              )
            if (event.kind === 'requestPending') {
              const priorRequest = yield* findRequestState({ runId, requestId: event.request.requestId })
              if (
                event.request.runId !== run.id ||
                event.request.generation !== run.generation ||
                (event.request.sessionId !== undefined && event.request.sessionId !== run.sessionId) ||
                Option.isSome(priorRequest)
              ) {
                return yield* Effect.fail(safeError('membership-conflict', 'Agent request does not belong to this Run'))
              }
            } else if (event.kind === 'requestResolved') {
              const request = yield* findRequestState({ runId, requestId: event.requestId })
              if (Option.getOrUndefined(request)?.state !== 'pending')
                return yield* Effect.fail(
                  safeError('membership-conflict', 'Agent request response has no unresolved request in this Run'),
                )
            }

            const suppliedTurnId =
              row.state === 'claimed'
                ? undefined
                : event.kind === 'goalTurnStarted' ||
                    event.kind === 'goalTurnCompleted' ||
                    event.kind === 'turnStarted' ||
                    event.kind === 'turnCompleted' ||
                    event.kind === 'turnInterrupted' ||
                    event.kind === 'turnFailed'
                  ? event.nativeTurnId
                  : undefined
            const currentTurnId = run.nativeTurnId ?? row.nativeTurnId ?? null
            if (event.kind === 'goalTurnStarted' && (run.goal?.status !== 'active' || currentTurnId !== null))
              return yield* Effect.fail(
                safeError('invalid-transition', 'Native goal turn can start only after an active goal boundary'),
              )
            if (
              event.kind === 'goalTurnCompleted' &&
              (run.goal?.status === undefined || currentTurnId !== event.nativeTurnId)
            )
              return yield* Effect.fail(
                safeError('invalid-transition', 'Native goal turn completion does not match the active turn'),
              )
            if (event.kind === 'turnStarted' && run.goal?.status === 'active')
              return yield* Effect.fail(
                safeError('invalid-transition', 'Active native goals must use a goal turn boundary'),
              )
            if (
              (event.kind === 'turnCompleted' || event.kind === 'turnInterrupted' || event.kind === 'turnFailed') &&
              run.goal?.status === 'active'
            )
              return yield* Effect.fail(
                safeError('invalid-transition', 'An active native goal cannot terminate its owning Run'),
              )
            if (
              suppliedTurnId &&
              ((currentTurnId && suppliedTurnId !== currentTurnId) ||
                (row.nativeTurnId && suppliedTurnId !== row.nativeTurnId))
            ) {
              return yield* Effect.fail(safeError('membership-conflict', 'Driver event native turn ID changed'))
            }
            const nativeTurnId = suppliedTurnId ?? currentTurnId
            let updatedRun = run
            const transitionWithNativeId = (
              status: AgentRunStatus,
              details: Parameters<typeof transitionAgentRun>[3] = {},
            ) =>
              transition(run, status, command.occurredAt, {
                ...details,
                ...(nativeTurnId !== null ? { nativeTurnId } : {}),
              })

            if (run.status === 'completed' || run.status === 'failed' || run.status === 'interrupted')
              return yield* Effect.fail(
                safeError('invalid-transition', 'Terminal Run cannot accept another driver event'),
              )
            switch (event.kind) {
              case 'goalUpdated':
                updatedRun = { ...run, goal: event.goal }
                if (event.goal?.status === 'active' && updatedRun.status === 'starting')
                  updatedRun = yield* transition(updatedRun, 'running', command.occurredAt)
                break
              case 'goalTurnStarted':
                {
                  const boundary = startAgentGoalTurn(run, event.nativeTurnId, command.occurredAt)
                  if (!boundary.ok)
                    return yield* Effect.fail(
                      safeError('invalid-transition', 'Goal turn start is not valid for this Run'),
                    )
                  updatedRun = boundary.run
                }
                break
              case 'goalTurnCompleted':
                {
                  const boundary = completeAgentGoalTurn(run, event.nativeTurnId)
                  if (!boundary.ok)
                    return yield* Effect.fail(
                      safeError('invalid-transition', 'Goal turn completion does not match the active turn'),
                    )
                  updatedRun = boundary.run
                }
                break
              case 'capabilitiesUpdated':
                if (run.sessionId)
                  yield* sql`UPDATE workspace_agent_session SET capabilities = ${encode(event.capabilities)} WHERE id = ${run.sessionId}`
                break
              case 'turnStarted':
                if (run.status === 'starting' || run.status === 'awaitingInput')
                  updatedRun = yield* transitionWithNativeId('running')
                else if (run.status !== 'running' && run.status !== 'interruptRequested')
                  return yield* Effect.fail(safeError('invalid-transition', 'Turn start is not valid for this Run'))
                break
              case 'turnCompleted':
                updatedRun = yield* transitionWithNativeId('completed')
                break
              case 'turnInterrupted':
                updatedRun = yield* transitionWithNativeId('interrupted')
                break
              case 'turnFailed':
                updatedRun = yield* transitionWithNativeId('failed', { failure: 'driver-failed' })
                break
              case 'requestPending':
                if (run.status === 'running') updatedRun = yield* transitionWithNativeId('awaitingInput')
                else if (run.status === 'starting') {
                  const started = yield* transition(run, 'running', command.occurredAt)
                  updatedRun = yield* transition(started, 'awaitingInput', command.occurredAt)
                } else if (run.status !== 'awaitingInput' && run.status !== 'interruptRequested')
                  return yield* Effect.fail(safeError('invalid-transition', 'Agent request is not valid for this Run'))
                break
              case 'requestResolved':
                if (run.status === 'awaitingInput') {
                  const unresolvedRequests = yield* sql`
                    SELECT request_id FROM workspace_driver_request_state
                    WHERE run_id = ${runId} AND state = 'pending' AND request_id <> ${event.requestId}
                  `
                  if (unresolvedRequests.length === 0) updatedRun = yield* transitionWithNativeId('running')
                } else if (run.status !== 'running' && run.status !== 'interruptRequested')
                  return yield* Effect.fail(safeError('invalid-transition', 'Agent response is not valid for this Run'))
                break
              default:
                break
            }
            if (event.kind !== 'goalTurnCompleted' && nativeTurnId !== null && updatedRun.nativeTurnId !== nativeTurnId)
              updatedRun = { ...updatedRun, nativeTurnId }

            yield* persistRun(updatedRun)
            if (event.kind === 'requestPending') {
              yield* sql`
                INSERT INTO workspace_driver_request_state (run_id, request_id, state)
                VALUES (${runId}, ${event.request.requestId}, 'pending')
              `
            } else if (event.kind === 'requestResolved') {
              yield* sql`
                UPDATE workspace_driver_request_state SET state = 'resolved'
                WHERE run_id = ${runId} AND request_id = ${event.requestId} AND state = 'pending'
              `
              const stored = yield* findResponseIntent({ runId, requestId: event.requestId }).pipe(storedData)
              if (Option.isSome(stored)) {
                const response = stored.value.payload
                yield* sql`UPDATE workspace_request_response_intent SET state = 'resolved', payload = ${encode({ ...response, state: 'resolved' })} WHERE run_id = ${runId} AND request_id = ${event.requestId}`
              }
            } else if (
              event.kind === 'turnCompleted' ||
              event.kind === 'turnInterrupted' ||
              event.kind === 'turnFailed'
            ) {
              yield* sql`
                UPDATE workspace_driver_request_state SET state = 'expired'
                WHERE run_id = ${runId} AND state = 'pending'
              `
              yield* sql`
                UPDATE workspace_dispatch_intent SET state = 'settled'
                WHERE run_id = ${runId} AND state = 'accepted'
              `
            }
            if (nativeTurnId !== null)
              yield* sql`UPDATE workspace_dispatch_intent SET native_turn_id = ${nativeTurnId} WHERE run_id = ${runId}`
            else if (event.kind === 'goalTurnCompleted')
              yield* sql`UPDATE workspace_dispatch_intent SET native_turn_id = NULL WHERE run_id = ${runId}`
            const storedEvent =
              row.state === 'claimed' && suppliedTurnId !== undefined
                ? { ...event, nativeTurnId: undefined }
                : command.event
            const data = { eventId: command.eventId, event: storedEvent }
            const sequence = yield* appendEvent(updatedRun, 'driverEvent', command.occurredAt, data)
            const requestChanged = event.kind === 'requestPending' || event.kind === 'requestResolved'
            if (requestChanged || updatedRun.status !== run.status)
              yield* syncDelegationLiveState(updatedRun, requestChanged)
            yield* sql`
              INSERT INTO workspace_driver_event_identity (run_id, event_id, fingerprint, sequence)
              VALUES (${runId}, ${command.eventId}, ${eventFingerprint}, ${sequence})
            `
            // Returned as stored, like a replay reads it: the in-memory command can carry keys set to undefined,
            // which the worker RPC codec rejects.
            return yield* decodeCommittedDriverEvent({
              sequence,
              schemaVersion: 1,
              kind: 'driverEvent',
              runId: updatedRun.id,
              taskId: updatedRun.taskId,
              generation: updatedRun.generation,
              occurredAt: command.occurredAt,
              data: yield* decodeEventData('driverEvent', encode(data)),
            })
          }),
        )
      }),
    )

  const recordConversationHandoff = (
    runId: Parameters<WorkspaceStore['Service']['recordConversationHandoff']>[0],
    command: Parameters<WorkspaceStore['Service']['recordConversationHandoff']>[1],
  ) =>
    guard(
      Effect.gen(function* () {
        const decoded = yield* decodeHandoffCommand(command)
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { row, run } = yield* loadOwnedDispatch(runId, decoded.ownerEpoch)
            if (row.state !== 'claimed' || run.sessionId != null)
              return yield* Effect.fail(safeError('invalid-transition', 'Context handoff must precede session startup'))
            const prior = yield* findHandoffEvent(runId).pipe(orInvalidData(storedEventError))
            if (Option.isSome(prior)) return yield* decodeEventRow(prior.value)
            const sequence = yield* appendEvent(run, 'contextHandoff', decoded.occurredAt, decoded.handoff)
            const committed = yield* loadEvent(sequence)
            if (Option.isNone(committed))
              return yield* Effect.fail(safeError('invalid-data', 'Committed handoff event is missing'))
            return yield* decodeEventRow(committed.value)
          }),
        )
      }),
    )

  const failDispatch = (
    runId: Parameters<WorkspaceStore['Service']['failDispatch']>[0],
    command: Parameters<WorkspaceStore['Service']['failDispatch']>[1],
  ) =>
    guard(
      Effect.gen(function* () {
        yield* decodeDispatchFailure(command)
        yield* decodeWorkerEpoch(command.ownerEpoch)
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const found = yield* findFailingIntent(runId)
            if (Option.isNone(found))
              return yield* Effect.fail(safeError('not-found', 'Dispatch intent does not exist'))
            const intent = found.value
            let state = intent.state
            let run: AgentRun
            const pendingLaunchFailure = intent.state === 'pending' && intent.ownerEpoch === null
            if (pendingLaunchFailure) {
              if (command.outcome !== 'failed' || command.reason !== 'launch-failed')
                return yield* Effect.fail(
                  safeError('invalid-transition', 'Pending dispatch can only fail before launch'),
                )
              const retiredEpoch = yield* readRetiredEpoch()
              if (command.ownerEpoch <= retiredEpoch)
                return yield* Effect.fail(safeError('stale-epoch', 'Worker epoch has already been retired'))
              run = yield* decodeRun(intent.runPayload)
            } else {
              const owned = yield* loadOwnedDispatch(runId, command.ownerEpoch)
              state = owned.row.state
              run = owned.run
            }
            if (
              ((state === 'failed' && run.status === 'failed') ||
                (state === 'uncertain' && run.status === 'uncertain')) &&
              run.failure === command.reason
            ) {
              return
            }
            const definitePreSubmitFailure =
              (state === 'pending' || state === 'claimed') &&
              command.outcome === 'failed' &&
              command.reason === 'launch-failed'
            const outcome = definitePreSubmitFailure ? 'failed' : 'uncertain'
            const terminalStatus = outcome === 'failed' ? 'failed' : 'uncertain'
            if (state !== 'pending' && state !== 'claimed' && state !== 'accepted')
              return yield* Effect.fail(safeError('invalid-transition', 'Dispatch can no longer be failed'))
            const failedRun = yield* transition(run, terminalStatus, command.occurredAt, {
              failure: command.reason,
            })
            yield* persistRun(failedRun)
            yield* sql`UPDATE workspace_driver_request_state SET state = 'expired' WHERE run_id = ${runId} AND state = 'pending'`
            yield* syncDelegationLiveState(failedRun)
            if (pendingLaunchFailure) {
              yield* sql`
                UPDATE workspace_dispatch_intent SET state = 'failed', owner_epoch = ${command.ownerEpoch}
                WHERE run_id = ${runId} AND state = 'pending' AND owner_epoch IS NULL
              `
            } else {
              yield* sql`UPDATE workspace_dispatch_intent SET state = ${outcome} WHERE run_id = ${runId}`
            }
            if (outcome === 'failed') yield* releaseSideChatBringBacks(runId)
            yield* appendEvent(
              failedRun,
              terminalStatus === 'failed' ? 'runFailed' : 'runUncertain',
              command.occurredAt,
              {
                reason: command.reason,
              },
            )
          }),
        )
      }),
    )

  const requestInterrupt = (
    runId: Parameters<WorkspaceStore['Service']['requestInterrupt']>[0],
    ownerEpoch: number,
    requestedAt: string,
    shutdown = false,
  ) =>
    guard(
      Effect.gen(function* () {
        yield* decodeWorkerEpoch(ownerEpoch)
        yield* decodeTimestamp(requestedAt).pipe(orInvalidData('Interrupt request timestamp is invalid'))
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const { row, run } = yield* loadOwnedDispatch(runId, ownerEpoch)
            if (run.status === 'interruptRequested') return
            if (row.state !== 'claimed' && row.state !== 'accepted')
              return yield* Effect.fail(
                safeError('invalid-transition', 'Run cannot be interrupted in its current state'),
              )
            const interrupted = yield* transition(run, 'interruptRequested', requestedAt)
            yield* persistRun(interrupted)
            yield* syncDelegationLiveState(interrupted)
            yield* appendEvent(interrupted, 'runInterruptRequested', requestedAt, {
              ownerEpoch,
              ...(shutdown ? { shutdown } : {}),
            })
          }),
        )
      }),
    )

  return {
    beginRun,
    claimDispatch,
    bindNativeSession,
    acknowledgeDispatch,
    recordDriverEvent,
    recordConversationHandoff,
    failDispatch,
    requestInterrupt,
  }
}

export type Dispatch = ReturnType<typeof makeDispatch>
