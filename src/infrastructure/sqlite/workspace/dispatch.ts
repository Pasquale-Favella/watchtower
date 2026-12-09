import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import { completeAgentGoalTurn, startAgentGoalTurn, transitionAgentRun } from '@/core/domain/execution/lifecycle.js'
import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import type { Delegations } from '@/infrastructure/sqlite/workspace/delegations.js'
import type { DispatchOwnership } from '@/infrastructure/sqlite/workspace/dispatch-ownership.js'
import {
  appendEvent,
  decodeRun,
  decodeStoredEvent,
  decodeWorkerEpoch,
  persistRun,
  transition,
} from '@/infrastructure/sqlite/workspace/execution-records.js'
import type { Projects } from '@/infrastructure/sqlite/workspace/projects.js'
import {
  fingerprint,
  matchesReceipt,
  receiptFingerprint,
  type Receipts,
} from '@/infrastructure/sqlite/workspace/receipts.js'
import type { SideChats } from '@/infrastructure/sqlite/workspace/side-chats.js'
import {
  decodeJson,
  encode,
  safeError,
  timestampSchema,
  type WorkspaceStoreContext,
} from '@/infrastructure/sqlite/workspace/store-support.js'
import {
  agentAccessModeSchema,
  agentConfigValuesSchema,
  type AgentDriverEvent,
  type AgentRun,
  type AgentRunStatus,
  DEFAULT_AGENT_ACCESS_MODE,
} from '@/shared/schemas/execution.js'
import { promptAttachmentsSchema } from '@/shared/schemas/prompt-context.js'
import { agentSessionIdSchema, projectIdSchema, workspaceCheckoutSchema } from '@/shared/schemas/workspace.js'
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
} from '@/shared/schemas/workspace-store.js'

export function makeDispatch(
  ctx: WorkspaceStoreContext,
  deps: Pick<Receipts, 'lookupReceipt'> &
    Pick<Projects, 'checkCheckoutAdmission'> &
    Pick<Delegations, 'syncDelegationLiveState'> &
    Pick<DispatchOwnership, 'loadOwnedDispatch'> &
    Pick<SideChats, 'releaseSideChatBringBacks'>,
) {
  const { sql, guard } = ctx
  const {
    lookupReceipt,
    checkCheckoutAdmission,
    syncDelegationLiveState,
    loadOwnedDispatch,
    releaseSideChatBringBacks,
  } = deps

  const beginRun = (command: BeginRunCommand) =>
    guard(
      Effect.gen(function* () {
        yield* Schema.decodeUnknownEffect(beginRunCommandSchema)(command).pipe(
          Effect.mapError(() => safeError('invalid-data', 'Run command data is invalid')),
        )
        const receipt = yield* sql.withTransaction(
          Effect.gen(function* () {
            const commandFingerprint = receiptFingerprint('beginRun', command)
            const { key: commandKey, prior } = yield* lookupReceipt(command.commandId)
            if (prior[0]) {
              if (!matchesReceipt(String(prior[0].fingerprint), 'beginRun', command))
                return yield* Effect.fail(
                  safeError('command-conflict', 'Command ID was already used with different input'),
                )
              const saved = yield* decodeJson(
                Schema.Struct({
                  commandId: Schema.String,
                  runId: Schema.String,
                  acceptedAt: Schema.String,
                  replayed: Schema.Boolean,
                }),
              )(String(prior[0].payload))
              return { ...saved, replayed: true } as CommandReceipt
            }

            const rows = yield* sql`
        SELECT t.project_id AS task_project, t.archived, c.task_id AS conversation_task,
          w.project_id AS checkout_project,
          json_extract(w.payload, '$.scratchConversationId') AS checkout_owner,
          CASE WHEN t.side_chat = 1 THEN json_extract(c.payload, '$.inheritedCheckoutId') END AS side_chat_checkout,
          (SELECT r.checkout_id FROM workspace_delegation d
            JOIN workspace_agent_run r ON r.id = d.parent_run_id
            WHERE d.child_conversation_id = c.id AND d.child_task_id = t.id
              AND json_extract(d.payload, '$.isolation') = 'shared'
              AND json_extract(d.payload, '$.checkoutId') = r.checkout_id) AS delegated_checkout
        FROM workspace_task t
        JOIN workspace_conversation c ON c.id = ${command.conversationId}
        JOIN workspace_checkout w ON w.id = ${command.checkoutId}
        WHERE t.id = ${command.taskId}
      `
            if (rows.length === 0)
              return yield* Effect.fail(safeError('not-found', 'Task, Conversation or checkout does not exist'))
            const membership = rows[0] as {
              task_project: string
              archived: number
              conversation_task: string
              checkout_project: string
              checkout_owner: string | null
              side_chat_checkout: string | null
              delegated_checkout: string | null
            }
            if (
              membership.archived ||
              membership.conversation_task !== command.taskId ||
              membership.task_project !== membership.checkout_project
            ) {
              return yield* Effect.fail(
                safeError(
                  'membership-conflict',
                  'Task, Conversation and checkout must belong to the same active Project',
                ),
              )
            }

            if (
              membership.checkout_owner !== null &&
              membership.checkout_owner !== command.conversationId &&
              membership.side_chat_checkout !== command.checkoutId &&
              membership.delegated_checkout !== command.checkoutId
            )
              return yield* safeError('membership-conflict', 'Chat folder belongs to another Conversation')

            if (command.nativeSessionId) {
              const knownSessions = yield* sql`
        SELECT task_id, conversation_id, checkout_id, generation
        FROM workspace_agent_session
        WHERE driver_id = ${command.driverId} AND connection_id = ${command.connectionId}
          AND native_session_id = ${command.nativeSessionId}
      `
              if (
                knownSessions[0] &&
                (knownSessions[0].task_id !== command.taskId ||
                  knownSessions[0].conversation_id !== command.conversationId ||
                  knownSessions[0].checkout_id !== command.checkoutId ||
                  Number(knownSessions[0].generation) !== command.generation)
              ) {
                return yield* Effect.fail(
                  safeError('membership-conflict', 'Native session identity belongs to another execution context'),
                )
              }
            }

            yield* checkCheckoutAdmission(command.checkoutId)
            // Unresolved outcomes retain their checkout/session fence. Active turns fence the whole Conversation.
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
              ? yield* sql`SELECT payload FROM workspace_agent_run WHERE id = ${command.retryOfRunId} AND task_id = ${command.taskId}`
              : []
            if (command.retryOfRunId && previous.length === 0)
              return yield* Effect.fail(safeError('not-found', 'Retry source Run does not exist for this Task'))
            let attempt = 1
            if (previous[0]) {
              const previousRun = yield* decodeRun(String(previous[0].payload))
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
            yield* sql`INSERT INTO workspace_message (id, run_id, conversation_id, role, content, created_at, origin, delegation_id, chat_sender) VALUES (${`user:${run.id}`}, ${run.id}, ${command.conversationId}, 'user', ${command.prompt}, ${command.issuedAt}, ${command.origin ?? 'user'}, ${command.delegationId ?? null}, ${command.origin === 'chat' && command.chatSender ? encode(command.chatSender) : null})`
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
            const worker =
              yield* sql`SELECT CAST(retired_epoch AS TEXT) AS retired_epoch, CAST(allocated_epoch AS TEXT) AS allocated_epoch FROM workspace_worker_epoch WHERE singleton = 1`
            const retiredEpoch = Number(worker[0]?.retired_epoch)
            const allocatedEpoch = Number(worker[0]?.allocated_epoch)
            if (
              !Number.isSafeInteger(retiredEpoch) ||
              retiredEpoch < 0 ||
              !Number.isSafeInteger(allocatedEpoch) ||
              allocatedEpoch < 0
            )
              return yield* Effect.fail(safeError('invalid-data', 'Stored workspace owner epoch is invalid'))
            // Keep the old caller-owned path only for databases that have never allocated an epoch here.
            if (ownerEpoch <= retiredEpoch || (allocatedEpoch > 0 && ownerEpoch !== allocatedEpoch))
              return yield* Effect.fail(safeError('stale-epoch', 'Worker epoch has already been retired'))
            const rows = yield* sql`
              SELECT i.*, r.payload AS run_payload, r.task_id AS run_task_id,
                r.checkout_id AS run_checkout_id, r.generation AS run_generation,
                t.project_id AS project_id, t.archived,
                c.project_id AS checkout_project_id, c.payload AS checkout_payload
              FROM workspace_dispatch_intent i
              JOIN workspace_agent_run r ON r.id = i.run_id
              JOIN workspace_task t ON t.id = r.task_id
              JOIN workspace_checkout c ON c.id = r.checkout_id
              WHERE i.run_id = ${runId}
            `
            if (!rows[0]) return yield* Effect.fail(safeError('not-found', 'Dispatch intent does not exist'))
            const intent = rows[0] as Record<string, unknown>
            if (intent.state !== 'pending')
              return yield* Effect.fail(safeError('admission-conflict', 'Dispatch intent is not pending'))
            const current = yield* decodeRun(String(intent.run_payload))
            if (
              intent.task_id !== intent.run_task_id ||
              intent.checkout_id !== intent.run_checkout_id ||
              Number(intent.generation) !== Number(intent.run_generation) ||
              current.generation !== Number(intent.generation) ||
              intent.archived ||
              intent.project_id !== intent.checkout_project_id
            ) {
              return yield* Effect.fail(
                safeError('membership-conflict', 'Dispatch Task and checkout membership is inconsistent'),
              )
            }
            const checkout = yield* decodeJson(workspaceCheckoutSchema)(String(intent.checkout_payload))
            const projectId = yield* Schema.decodeUnknownEffect(projectIdSchema)(intent.project_id).pipe(
              Effect.mapError(() => safeError('invalid-data', 'Stored project identity failed validation')),
            )
            if (checkout.id !== intent.checkout_id || checkout.projectId !== projectId)
              return yield* Effect.fail(
                safeError('membership-conflict', 'Dispatch checkout payload does not match stored membership'),
              )
            yield* checkCheckoutAdmission(checkout.id)
            const accessMode = yield* Schema.decodeUnknownEffect(agentAccessModeSchema)(intent.access_mode).pipe(
              Effect.mapError(() => safeError('invalid-data', 'Stored access mode failed validation')),
            )
            const knownSessions = intent.requested_native_session_id
              ? yield* sql`SELECT id, task_id, conversation_id, checkout_id, generation FROM workspace_agent_session WHERE driver_id = ${intent.driver_id} AND connection_id = ${intent.connection_id} AND native_session_id = ${intent.requested_native_session_id}`
              : []
            const knownSession = knownSessions[0]
            if (
              knownSession &&
              (knownSession.task_id !== intent.task_id ||
                knownSession.conversation_id !== intent.conversation_id ||
                knownSession.checkout_id !== intent.checkout_id ||
                Number(knownSession.generation) !== Number(intent.generation))
            )
              return yield* Effect.fail(
                safeError('membership-conflict', 'Native session does not match the claimed context'),
              )
            const agentSessionId = knownSession
              ? yield* Schema.decodeUnknownEffect(agentSessionIdSchema)(knownSession.id).pipe(
                  Effect.mapError(() => safeError('invalid-data', 'Stored native session identity is invalid')),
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
              taskId: String(intent.task_id),
              conversationId: String(intent.conversation_id),
              ownerEpoch,
              provisionalAgentSessionId: String(intent.provisional_session_id),
              ...(agentSessionId ? { agentSessionId } : {}),
              driverId: String(intent.driver_id),
              connectionId: String(intent.connection_id),
              checkoutId: String(intent.checkout_id),
              workspacePath: checkout.path,
              generation: Number(intent.generation),
              prompt: String(intent.prompt),
              attachments: yield* decodeJson(promptAttachmentsSchema)(String(intent.attachments ?? '[]')),
              modelId: intent.model_id as string | null,
              modeId: intent.mode_id as string | null,
              configValues: yield* decodeJson(agentConfigValuesSchema)(String(intent.config_values ?? '{}')),
              accessMode,
              nativeSessionId: intent.requested_native_session_id as string | null,
            } as DispatchClaim
          }),
        )
      }),
    )

  const associateNativeSession = Effect.fnUntraced(function* (
    runId: Parameters<WorkspaceStore['Service']['bindNativeSession']>[0],
    binding: Parameters<WorkspaceStore['Service']['bindNativeSession']>[1],
  ) {
    yield* Schema.decodeUnknownEffect(nativeSessionBindingSchema)(binding).pipe(
      Effect.mapError(() => safeError('invalid-data', 'Native session binding is invalid')),
    )
    const { row, run } = yield* loadOwnedDispatch(runId, binding.ownerEpoch)
    if (row.state !== 'claimed' && row.state !== 'accepted')
      return yield* Effect.fail(safeError('invalid-transition', 'Native session cannot bind to this dispatch'))
    if (binding.generation !== run.generation || binding.generation !== Number(row.generation))
      return yield* Effect.fail(safeError('membership-conflict', 'Native session generation does not match the Run'))
    if (row.requested_native_session_id && row.requested_native_session_id !== binding.nativeSessionId)
      return yield* Effect.fail(safeError('membership-conflict', 'Native session does not match the requested session'))
    if (row.native_session_id && row.native_session_id !== binding.nativeSessionId)
      return yield* Effect.fail(safeError('membership-conflict', 'Native session identity changed during binding'))

    const existing = yield* sql`
      SELECT id, task_id, conversation_id, checkout_id, generation, driver_id, connection_id
      FROM workspace_agent_session
      WHERE driver_id = ${row.driver_id} AND connection_id = ${row.connection_id}
        AND native_session_id = ${binding.nativeSessionId}
    `
    let sessionId = String(row.provisional_session_id)
    if (existing[0]) {
      const session = existing[0] as Record<string, unknown>
      if (
        session.task_id !== row.task_id ||
        session.conversation_id !== row.conversation_id ||
        session.checkout_id !== row.checkout_id ||
        Number(session.generation) !== Number(row.generation) ||
        session.driver_id !== row.driver_id ||
        session.connection_id !== row.connection_id
      ) {
        return yield* Effect.fail(
          safeError('membership-conflict', 'Native session identity belongs to another execution context'),
        )
      }
      sessionId = String(session.id)
    } else {
      yield* sql`INSERT INTO workspace_agent_session (id, task_id, conversation_id, checkout_id, generation, driver_id, connection_id, native_session_id, status) VALUES (${row.provisional_session_id}, ${row.task_id}, ${row.conversation_id}, ${row.checkout_id}, ${Number(row.generation)}, ${row.driver_id}, ${row.connection_id}, ${binding.nativeSessionId}, 'active')`
    }
    if (run.sessionId && run.sessionId !== sessionId)
      return yield* Effect.fail(safeError('membership-conflict', 'Agent Session changed during native session binding'))
    if (binding.capabilities)
      yield* sql`UPDATE workspace_agent_session SET capabilities = ${encode(binding.capabilities)} WHERE id = ${sessionId}`
    if (!run.sessionId) {
      const associatedRun = { ...run, sessionId: sessionId as AgentRun['sessionId'] }
      yield* sql`UPDATE workspace_agent_run SET session_id = ${sessionId}, payload = ${encode(associatedRun)} WHERE id = ${runId}`
    }
    if (!row.native_session_id)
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
            const generationRows = yield* sql`SELECT generation FROM workspace_dispatch_intent WHERE run_id = ${runId}`
            const intentRows = yield* sql`
              SELECT state, owner_epoch, native_session_id, native_turn_id
              FROM workspace_dispatch_intent WHERE run_id = ${runId}
            `
            const prior = intentRows[0] as Record<string, unknown> | undefined
            if (!prior) return yield* Effect.fail(safeError('not-found', 'Dispatch intent does not exist'))
            if (
              prior.state === 'settled' &&
              Number(prior.owner_epoch) === acknowledgement.ownerEpoch &&
              prior.native_session_id === acknowledgement.nativeSessionId &&
              prior.native_turn_id === (acknowledgement.nativeTurnId ?? null)
            )
              return
            const binding = {
              ownerEpoch: acknowledgement.ownerEpoch,
              nativeSessionId: acknowledgement.nativeSessionId,
              generation: Number(generationRows[0]?.generation),
              recordedAt: acknowledgement.acknowledgedAt,
            }
            const associated = yield* associateNativeSession(runId, binding)
            if (associated.row.state === 'accepted') {
              const acceptedTurnId = associated.row.native_turn_id as string | null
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
              (associated.row.native_turn_id &&
                acknowledgement.nativeTurnId &&
                associated.row.native_turn_id !== acknowledgement.nativeTurnId)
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
        yield* Schema.decodeUnknownEffect(recordDriverEventCommandSchema)(command).pipe(
          Effect.mapError(() => safeError('invalid-data', 'Driver event command is invalid')),
        )
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { row, run } = yield* loadOwnedDispatch(runId, command.ownerEpoch, true)
            if (command.generation !== run.generation || command.generation !== Number(row.generation))
              return yield* Effect.fail(
                safeError('membership-conflict', 'Driver event generation does not match the Run'),
              )

            const eventFingerprint = fingerprint(command)
            const prior = yield* sql`
              SELECT fingerprint, sequence FROM workspace_driver_event_identity
              WHERE run_id = ${runId} AND event_id = ${command.eventId}
            `
            if (prior[0]) {
              if (prior[0].fingerprint !== eventFingerprint)
                return yield* Effect.fail(
                  safeError('command-conflict', 'Driver event ID was already used with different input'),
                )
              const savedRows = yield* sql`
                SELECT sequence, schema_version, kind, run_id, task_id, generation, occurred_at, payload
                FROM workspace_execution_event WHERE sequence = ${Number(prior[0].sequence)}
              `
              if (!savedRows[0])
                return yield* Effect.fail(safeError('invalid-data', 'Committed driver event is missing'))
              return yield* decodeStoredEvent(savedRows[0] as Record<string, unknown>)
            }
            const boundButUnaccepted = row.state === 'claimed' && row.native_session_id !== null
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
              (event.nativeSessionId !== row.session_native_session_id || event.generation !== run.generation)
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
              const priorRequest = yield* sql`
                SELECT state FROM workspace_driver_request_state
                WHERE run_id = ${runId} AND request_id = ${event.request.requestId}
              `
              if (
                event.request.runId !== run.id ||
                event.request.generation !== run.generation ||
                (event.request.sessionId !== undefined && event.request.sessionId !== run.sessionId) ||
                priorRequest.length > 0
              ) {
                return yield* Effect.fail(safeError('membership-conflict', 'Agent request does not belong to this Run'))
              }
            } else if (event.kind === 'requestResolved') {
              const request = yield* sql`
                SELECT state FROM workspace_driver_request_state
                WHERE run_id = ${runId} AND request_id = ${event.requestId}
              `
              if (request[0]?.state !== 'pending')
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
            const currentTurnId = run.nativeTurnId ?? (row.native_turn_id as string | null) ?? null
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
                (row.native_turn_id && suppliedTurnId !== row.native_turn_id))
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
              const responses =
                yield* sql`SELECT payload FROM workspace_request_response_intent WHERE run_id = ${runId} AND request_id = ${event.requestId}`
              if (responses[0]) {
                const response = yield* decodeJson(requestResponseIntentSchema)(String(responses[0].payload))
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
            return yield* Schema.decodeUnknownEffect(workspaceExecutionEventSchema)({
              sequence,
              schemaVersion: 1,
              kind: 'driverEvent',
              runId: updatedRun.id,
              taskId: updatedRun.taskId,
              generation: updatedRun.generation,
              occurredAt: command.occurredAt,
              data,
            }).pipe(Effect.mapError(() => safeError('invalid-data', 'Committed driver event failed validation')))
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
        const decoded = yield* Schema.decodeUnknownEffect(recordConversationHandoffCommandSchema)(command).pipe(
          Effect.mapError(() => safeError('invalid-data', 'Conversation handoff metadata is invalid')),
        )
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const { row, run } = yield* loadOwnedDispatch(runId, decoded.ownerEpoch)
            if (row.state !== 'claimed' || run.sessionId != null)
              return yield* Effect.fail(safeError('invalid-transition', 'Context handoff must precede session startup'))
            const prior = yield* sql`
              SELECT sequence, schema_version, kind, run_id, task_id, generation, occurred_at, payload
              FROM workspace_execution_event WHERE run_id = ${runId} AND kind = 'contextHandoff'
              ORDER BY sequence LIMIT 1
            `
            if (prior[0]) return yield* decodeStoredEvent(prior[0] as Record<string, unknown>)
            const sequence = yield* appendEvent(run, 'contextHandoff', decoded.occurredAt, decoded.handoff)
            const rows = yield* sql`
              SELECT sequence, schema_version, kind, run_id, task_id, generation, occurred_at, payload
              FROM workspace_execution_event WHERE sequence = ${sequence}
            `
            if (!rows[0]) return yield* Effect.fail(safeError('invalid-data', 'Committed handoff event is missing'))
            return yield* decodeStoredEvent(rows[0] as Record<string, unknown>)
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
        yield* Schema.decodeUnknownEffect(dispatchFailureCommandSchema)(command).pipe(
          Effect.mapError(() => safeError('invalid-data', 'Dispatch failure command is invalid')),
        )
        yield* decodeWorkerEpoch(command.ownerEpoch)
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const intentRows = yield* sql`
              SELECT i.state, i.owner_epoch, r.payload AS run_payload
              FROM workspace_dispatch_intent i
              JOIN workspace_agent_run r ON r.id = i.run_id
              WHERE i.run_id = ${runId}
            `
            if (!intentRows[0]) return yield* Effect.fail(safeError('not-found', 'Dispatch intent does not exist'))
            let row = intentRows[0] as Record<string, unknown>
            let run: AgentRun
            const pendingLaunchFailure = row.state === 'pending' && row.owner_epoch === null
            if (pendingLaunchFailure) {
              if (command.outcome !== 'failed' || command.reason !== 'launch-failed')
                return yield* Effect.fail(
                  safeError('invalid-transition', 'Pending dispatch can only fail before launch'),
                )
              const worker = yield* sql`SELECT retired_epoch FROM workspace_worker_epoch WHERE singleton = 1`
              if (command.ownerEpoch <= Number(worker[0]?.retired_epoch ?? 0))
                return yield* Effect.fail(safeError('stale-epoch', 'Worker epoch has already been retired'))
              run = yield* decodeRun(String(row.run_payload))
            } else {
              const owned = yield* loadOwnedDispatch(runId, command.ownerEpoch)
              row = owned.row
              run = owned.run
            }
            if (
              ((row.state === 'failed' && run.status === 'failed') ||
                (row.state === 'uncertain' && run.status === 'uncertain')) &&
              run.failure === command.reason
            ) {
              return
            }
            const definitePreSubmitFailure =
              (row.state === 'pending' || row.state === 'claimed') &&
              command.outcome === 'failed' &&
              command.reason === 'launch-failed'
            const outcome = definitePreSubmitFailure ? 'failed' : 'uncertain'
            const terminalStatus = outcome === 'failed' ? 'failed' : 'uncertain'
            if (row.state !== 'pending' && row.state !== 'claimed' && row.state !== 'accepted')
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
  ) =>
    guard(
      Effect.gen(function* () {
        yield* decodeWorkerEpoch(ownerEpoch)
        yield* Schema.decodeUnknownEffect(timestampSchema)(requestedAt).pipe(
          Effect.mapError(() => safeError('invalid-data', 'Interrupt request timestamp is invalid')),
        )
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
            yield* appendEvent(interrupted, 'runInterruptRequested', requestedAt, { ownerEpoch })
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
