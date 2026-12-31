import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import {
  WORKSPACE_WORKER_PROTOCOL_VERSION,
  WORKSPACE_WORKER_REQUEST_BYTE_CAPACITY,
  WORKSPACE_WORKER_REQUEST_CAPACITY,
  WORKSPACE_WORKER_RESPONSE_BYTE_CAPACITY,
  WorkspaceWorkerRpcGroup,
} from '@watchtower/shared/rpc/workspace-worker'
import { MANAGED_PROJECT_FOLDER } from '@watchtower/shared/schemas/workspace-projects'
import {
  gitInitializationConflictMessages,
  WORKSPACE_DATABASE_DAMAGED,
  WorkspaceStoreError,
} from '@watchtower/shared/schemas/workspace-store'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import type * as Result from 'effect/Result'
import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { describeWorkspaceFailureCause, type WorkspaceWorkerFailure } from './failure-report.js'

type WorkspaceRpcDefinition = RpcGroup.Rpcs<typeof WorkspaceWorkerRpcGroup>
type WorkspaceRpcTag = WorkspaceRpcDefinition['_tag']
type WorkspaceRpcSuccess<Tag extends WorkspaceRpcTag> = Rpc.Success<
  Extract<WorkspaceRpcDefinition, { readonly _tag: Tag }>
>

const safeMessages = {
  'not-found': 'Workspace record was not found.',
  'membership-conflict': 'Workspace operation conflicts with stored membership.',
  'command-conflict': 'Workspace command conflicts with a prior operation.',
  'admission-conflict': 'Workspace operation is not currently admissible.',
  'stale-epoch': 'Workspace worker epoch is stale.',
  'stale-request': 'Workspace request is no longer pending.',
  'invalid-transition': 'Workspace state transition is invalid.',
  'invalid-data': 'Workspace operation data is invalid.',
  'database-unavailable': 'Workspace database operation failed.',
  'database-damaged': WORKSPACE_DATABASE_DAMAGED,
  'worker-overloaded': 'Workspace worker is busy.',
} satisfies Record<WorkspaceStoreError['code'], string>

const safeError = (code: WorkspaceStoreError['code']): WorkspaceStoreError =>
  new WorkspaceStoreError({ code, message: safeMessages[code] })

function sanitizeError(error: unknown): WorkspaceStoreError {
  if (!(error instanceof WorkspaceStoreError)) return safeError('database-unavailable')
  if (error.code === 'membership-conflict' && error.message === MANAGED_PROJECT_FOLDER) return error
  if (
    error.code === 'admission-conflict' &&
    gitInitializationConflictMessages.some(message => message === error.message)
  )
    return error
  return safeError(error.code)
}

/**
 * A value can pass the decode check and still fail this encode, such as an undefined key in an
 * unknown record; RpcServer would then answer with a defect that reads as a dead worker.
 */
type ResponseEncoder = (value: unknown) => Result.Result<unknown, Schema.SchemaError>
const responseEncoders = new Map<string, ResponseEncoder>()
const responseEncoder = (rpc: { readonly _tag: string; readonly successSchema: Schema.Top }): ResponseEncoder => {
  let encoder = responseEncoders.get(rpc._tag)
  if (!encoder) {
    // Success schemas are plain data and need no services, but the group types them as
    // `Schema.Top`, so narrow as RpcServer does.
    const codec = Schema.toCodecJson(rpc.successSchema) as unknown as Schema.Codec<unknown, unknown>
    encoder = Schema.encodeUnknownResult(codec)
    responseEncoders.set(rpc._tag, encoder)
  }
  return encoder
}

const attachedCause = (error: WorkspaceStoreError): unknown => (error as { readonly cause?: unknown }).cause

const byteLength = (value: unknown): number => {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8')
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

export interface WorkspaceWorkerRpcServerOptions {
  readonly store: WorkspaceStore['Service']
  readonly onShutdown: Effect.Effect<void, unknown>
  /** Fails every request, the ready handshake included, before it reaches the store. */
  readonly refuseWith?: 'database-damaged'
  /**
   * Called once per request that fails with a generic error, with the cause the wire error leaves
   * out.
   */
  readonly onFailure?: (failure: WorkspaceWorkerFailure) => void
}

interface WorkspaceWorkerRpcStateService {
  readonly execute: <Tag extends WorkspaceRpcTag>(
    tag: Tag,
    payload: unknown,
    operation: () => Effect.Effect<WorkspaceRpcSuccess<Tag>, unknown>,
    mutation?: boolean,
  ) => Effect.Effect<WorkspaceRpcSuccess<Tag>, WorkspaceStoreError>
  readonly shutdown: () => Effect.Effect<void, WorkspaceStoreError>
}

class WorkspaceWorkerRpcState extends Context.Service<WorkspaceWorkerRpcState, WorkspaceWorkerRpcStateService>()(
  'watchtower/platform/WorkspaceWorkerRpcState',
) {}

export function workspaceWorkerRpcServerLayer(options: WorkspaceWorkerRpcServerOptions) {
  const stateLayer = Layer.effect(
    WorkspaceWorkerRpcState,
    Effect.gen(function* () {
      const drained = yield* Deferred.make<undefined>()
      const shutdownResult = yield* Deferred.make<Exit.Exit<void, WorkspaceStoreError>>()
      let activeRequests = 0
      let closing = false
      const report = (failure: WorkspaceWorkerFailure): void => {
        try {
          options.onFailure?.(failure)
        } catch {
          /* a diagnostic must never fail the request it describes */
        }
      }
      /** Domain outcomes are not failures. */
      const reportOperationFailure = (op: string, error: unknown): void => {
        if (!(error instanceof WorkspaceStoreError)) {
          report({ op, kind: 'store-error', ...describeWorkspaceFailureCause(error) })
          return
        }
        if (error.code !== 'database-unavailable' && error.code !== 'invalid-data') return
        const cause = attachedCause(error)
        const described = cause === undefined ? undefined : describeWorkspaceFailureCause(cause)
        report({
          op,
          kind: 'store-error',
          code: error.code,
          label: described?.label ?? error.message,
          ...(described?.location === undefined ? {} : { location: described.location }),
        })
      }

      const execute = <Tag extends WorkspaceRpcTag>(
        tag: Tag,
        payload: unknown,
        operation: () => Effect.Effect<WorkspaceRpcSuccess<Tag>, unknown>,
        mutation = false,
      ): Effect.Effect<WorkspaceRpcSuccess<Tag>, WorkspaceStoreError> =>
        Effect.suspend((): Effect.Effect<WorkspaceRpcSuccess<Tag>, WorkspaceStoreError> => {
          if (byteLength(payload) > WORKSPACE_WORKER_REQUEST_BYTE_CAPACITY) {
            return Effect.fail(safeError('invalid-data'))
          }

          const rpc = WorkspaceWorkerRpcGroup.requests.get(tag)
          if (!rpc || Schema.decodeUnknownResult(rpc.payloadSchema)(payload)._tag === 'Failure') {
            return Effect.fail(safeError('invalid-data'))
          }
          if (options.refuseWith) return Effect.fail(safeError(options.refuseWith))
          if (closing) {
            return Effect.fail(safeError('database-unavailable'))
          }
          if (activeRequests >= WORKSPACE_WORKER_REQUEST_CAPACITY) return Effect.fail(safeError('worker-overloaded'))

          activeRequests += 1
          const release = Effect.suspend(() => {
            activeRequests -= 1
            return closing && activeRequests === 0
              ? Deferred.succeed(drained, undefined).pipe(Effect.asVoid)
              : Effect.void
          })

          const result = Effect.suspend(operation).pipe(
            Effect.tapError(error => Effect.sync(() => reportOperationFailure(tag, error))),
            Effect.flatMap(value => {
              // Checked with the codec that sends it, so a response that cannot cross fails this
              // request alone.
              const encoded = responseEncoder(rpc)(value)
              if (encoded._tag === 'Failure') {
                report({ op: tag, kind: 'response-encode', ...describeWorkspaceFailureCause(encoded.failure) })
                return Effect.fail(safeError('database-unavailable'))
              }
              const bytes = byteLength(encoded.success)
              if (bytes > WORKSPACE_WORKER_RESPONSE_BYTE_CAPACITY) {
                report({
                  op: tag,
                  kind: 'response-limit',
                  code: 'response-limit',
                  ...(Number.isFinite(bytes) ? { count: bytes } : {}),
                })
                return Effect.fail(safeError('database-unavailable'))
              }
              return Effect.succeed(value)
            }),
            Effect.mapError(sanitizeError),
            Effect.catchDefect(defect => {
              report({ op: tag, kind: 'defect', ...describeWorkspaceFailureCause(defect) })
              return Effect.fail(safeError('database-unavailable'))
            }),
            Effect.ensuring(release),
          )

          return mutation ? Effect.uninterruptible(result) : result
        }).pipe(Effect.catchDefect(() => Effect.fail(safeError('database-unavailable'))))

      const awaitShutdown = (): Effect.Effect<void, WorkspaceStoreError> =>
        Deferred.await(shutdownResult).pipe(
          Effect.flatMap(exit => (Exit.isSuccess(exit) ? Effect.succeed(exit.value) : Effect.failCause(exit.cause))),
        )

      const shutdown = (): Effect.Effect<void, WorkspaceStoreError> =>
        Effect.suspend((): Effect.Effect<void, WorkspaceStoreError> => {
          const rpc = WorkspaceWorkerRpcGroup.requests.get('workspace-worker:shutdown')
          if (
            !rpc ||
            byteLength(undefined) > WORKSPACE_WORKER_REQUEST_BYTE_CAPACITY ||
            Schema.decodeUnknownResult(rpc.payloadSchema)(undefined)._tag === 'Failure'
          ) {
            return Effect.fail(safeError('invalid-data'))
          }

          if (closing) return awaitShutdown()
          closing = true
          const signalDrained =
            activeRequests === 0 ? Deferred.succeed(drained, undefined).pipe(Effect.asVoid) : Effect.void
          const closeExit: Effect.Effect<Exit.Exit<void, WorkspaceStoreError>> = Effect.suspend(
            () => options.onShutdown,
          ).pipe(
            Effect.mapError(sanitizeError),
            Effect.catchDefect(() => Effect.fail(safeError('database-unavailable'))),
            Effect.exit,
          )
          const closeAfterDrain = signalDrained.pipe(
            Effect.andThen(Deferred.await(drained)),
            Effect.andThen(closeExit),
            Effect.flatMap(exit => Deferred.succeed(shutdownResult, exit)),
            Effect.asVoid,
            Effect.andThen(awaitShutdown()),
          )
          return Effect.uninterruptible(closeAfterDrain)
        }).pipe(Effect.catchDefect(() => Effect.fail(safeError('database-unavailable'))))

      return WorkspaceWorkerRpcState.of({ execute, shutdown })
    }),
  )

  const execute = <Tag extends WorkspaceRpcTag>(
    tag: Tag,
    payload: unknown,
    operation: () => Effect.Effect<WorkspaceRpcSuccess<Tag>, unknown>,
    mutation = false,
  ) => Effect.flatMap(WorkspaceWorkerRpcState, state => state.execute(tag, payload, operation, mutation))

  const handlers = WorkspaceWorkerRpcGroup.toLayer({
    'workspace-worker:ready': () =>
      execute('workspace-worker:ready', undefined, () =>
        Effect.succeed({ protocolVersion: WORKSPACE_WORKER_PROTOCOL_VERSION }),
      ),
    'workspace-worker:registerProject': command =>
      execute('workspace-worker:registerProject', command, () => options.store.registerProject(command), true),
    'workspace-worker:checkUnmanagedProjectPath': request =>
      execute('workspace-worker:checkUnmanagedProjectPath', request, () =>
        options.store.checkUnmanagedProjectPath(request.path),
      ),
    'workspace-worker:reserveGitInitialization': request =>
      execute(
        'workspace-worker:reserveGitInitialization',
        request,
        () => options.store.reserveGitInitialization(request.path, request.reservationId),
        true,
      ),
    'workspace-worker:releaseGitInitialization': request =>
      execute(
        'workspace-worker:releaseGitInitialization',
        request,
        () => options.store.releaseGitInitialization(request.path, request.reservationId),
        true,
      ),
    'workspace-worker:registerCheckout': command =>
      execute('workspace-worker:registerCheckout', command, () => options.store.registerCheckout(command), true),
    'workspace-worker:createTask': command =>
      execute('workspace-worker:createTask', command, () => options.store.createTask(command), true),
    'workspace-worker:listActiveCoachRuns': request =>
      execute('workspace-worker:listActiveCoachRuns', request, () => options.store.listActiveCoachRuns(request.taskId)),
    'workspace-worker:getCoachChat': request =>
      execute('workspace-worker:getCoachChat', request, () => options.store.getCoachChat()),
    'workspace-worker:purgeCoachChat': request =>
      execute('workspace-worker:purgeCoachChat', request, () => options.store.purgeCoachChat(request.taskId), true),
    'workspace-worker:sweepCoachChats': request =>
      execute('workspace-worker:sweepCoachChats', request, () => options.store.sweepCoachChats(), true),
    'workspace-worker:getDirectorChat': request =>
      execute('workspace-worker:getDirectorChat', request, () => options.store.getDirectorChat()),
    'workspace-worker:readDirectorSettings': request =>
      execute('workspace-worker:readDirectorSettings', request, () => options.store.readDirectorSettings()),
    'workspace-worker:saveDirectorSettings': command =>
      execute(
        'workspace-worker:saveDirectorSettings',
        command,
        () => options.store.saveDirectorSettings(command),
        true,
      ),
    'workspace-worker:listDirectorLessons': request =>
      execute('workspace-worker:listDirectorLessons', request, () => options.store.listDirectorLessons()),
    'workspace-worker:saveDirectorLesson': lesson =>
      execute('workspace-worker:saveDirectorLesson', lesson, () => options.store.saveDirectorLesson(lesson), true),
    'workspace-worker:deleteDirectorLesson': request =>
      execute(
        'workspace-worker:deleteDirectorLesson',
        request,
        () => options.store.deleteDirectorLesson(request.lessonId),
        true,
      ),
    'workspace-worker:listDirectorChats': query =>
      execute('workspace-worker:listDirectorChats', query, () => options.store.listDirectorChats(query)),
    'workspace-worker:recordDirectorCheck': request =>
      execute(
        'workspace-worker:recordDirectorCheck',
        request,
        () => options.store.recordDirectorCheck(request.directorRunId, request.runIds),
        true,
      ),
    'workspace-worker:listChatActivity': query =>
      execute('workspace-worker:listChatActivity', query, () => options.store.listChatActivity(query)),
    'workspace-worker:listDirectorProposals': query =>
      execute('workspace-worker:listDirectorProposals', query, () => options.store.listDirectorProposals(query)),
    'workspace-worker:createDirectorProposal': command =>
      execute(
        'workspace-worker:createDirectorProposal',
        command,
        () => options.store.createDirectorProposal(command),
        true,
      ),
    'workspace-worker:approveDirectorProposal': command =>
      execute(
        'workspace-worker:approveDirectorProposal',
        command,
        () => options.store.approveDirectorProposal(command),
        true,
      ),
    'workspace-worker:dismissDirectorProposal': command =>
      execute(
        'workspace-worker:dismissDirectorProposal',
        command,
        () => options.store.dismissDirectorProposal(command),
        true,
      ),
    'workspace-worker:getDirectorReading': request =>
      execute('workspace-worker:getDirectorReading', request, () => options.store.getDirectorReading(request.runId)),
    'workspace-worker:readDirectorLearning': request =>
      execute('workspace-worker:readDirectorLearning', request, () => options.store.readDirectorLearning()),
    'workspace-worker:listDirectorUserMessages': query =>
      execute('workspace-worker:listDirectorUserMessages', query, () => options.store.listDirectorUserMessages(query)),
    'workspace-worker:startDirectorReading': reading =>
      execute(
        'workspace-worker:startDirectorReading',
        reading,
        () => options.store.startDirectorReading(reading),
        true,
      ),
    'workspace-worker:finishDirectorReading': command =>
      execute(
        'workspace-worker:finishDirectorReading',
        command,
        () => options.store.finishDirectorReading(command),
        true,
      ),
    'workspace-worker:answerDirectorSuggestions': command =>
      execute(
        'workspace-worker:answerDirectorSuggestions',
        command,
        () => options.store.answerDirectorSuggestions(command),
        true,
      ),
    'workspace-worker:listSchedules': request =>
      execute('workspace-worker:listSchedules', request, () => options.store.listSchedules()),
    'workspace-worker:rearmSchedule': command =>
      execute('workspace-worker:rearmSchedule', command, () => options.store.rearmSchedule(command), true),
    'workspace-worker:claimSchedule': command =>
      execute('workspace-worker:claimSchedule', command, () => options.store.claimSchedule(command), true),
    'workspace-worker:getQueuedScheduleRun': request =>
      execute('workspace-worker:getQueuedScheduleRun', request, () =>
        options.store.getQueuedScheduleRun(request.runId),
      ),
    'workspace-worker:settleScheduleRun': command =>
      execute('workspace-worker:settleScheduleRun', command, () => options.store.settleScheduleRun(command), true),
    'workspace-worker:listAutomations': request =>
      execute('workspace-worker:listAutomations', request, () => options.store.listAutomations()),
    'workspace-worker:saveAutomation': command =>
      execute('workspace-worker:saveAutomation', command, () => options.store.saveAutomation(command), true),
    'workspace-worker:deleteAutomation': request =>
      execute(
        'workspace-worker:deleteAutomation',
        request,
        () => options.store.deleteAutomation(request.automationId),
        true,
      ),
    'workspace-worker:startAutomation': command =>
      execute('workspace-worker:startAutomation', command, () => options.store.startAutomation(command), true),
    'workspace-worker:listAutomationRuns': request =>
      execute('workspace-worker:listAutomationRuns', request, () =>
        options.store.listAutomationRuns(request.automationId),
      ),
    'workspace-worker:renameTask': command =>
      execute('workspace-worker:renameTask', command, () => options.store.renameTask(command), true),
    'workspace-worker:setTaskArchived': command =>
      execute('workspace-worker:setTaskArchived', command, () => options.store.setTaskArchived(command), true),
    'workspace-worker:beginRun': command =>
      execute('workspace-worker:beginRun', command, () => options.store.beginRun(command), true),
    'workspace-worker:claimDispatch': ({ runId, ownerEpoch, claimedAt }) =>
      execute(
        'workspace-worker:claimDispatch',
        { runId, ownerEpoch, claimedAt },
        () => options.store.claimDispatch(runId, ownerEpoch, claimedAt),
        true,
      ),
    'workspace-worker:bindNativeSession': ({ runId, binding }) =>
      execute(
        'workspace-worker:bindNativeSession',
        { runId, binding },
        () => options.store.bindNativeSession(runId, binding),
        true,
      ),
    'workspace-worker:acknowledgeDispatch': ({ runId, acknowledgement }) =>
      execute(
        'workspace-worker:acknowledgeDispatch',
        { runId, acknowledgement },
        () => options.store.acknowledgeDispatch(runId, acknowledgement),
        true,
      ),
    'workspace-worker:recordDriverEvent': ({ runId, command }) =>
      execute(
        'workspace-worker:recordDriverEvent',
        { runId, command },
        () => options.store.recordDriverEvent(runId, command),
        true,
      ),
    'workspace-worker:recordConversationHandoff': ({ runId, command }) =>
      execute(
        'workspace-worker:recordConversationHandoff',
        { runId, command },
        () => options.store.recordConversationHandoff(runId, command),
        true,
      ),
    'workspace-worker:failDispatch': ({ runId, command }) =>
      execute(
        'workspace-worker:failDispatch',
        { runId, command },
        () => options.store.failDispatch(runId, command),
        true,
      ),
    'workspace-worker:requestInterrupt': ({ runId, ownerEpoch, requestedAt, shutdown }) =>
      execute(
        'workspace-worker:requestInterrupt',
        { runId, ownerEpoch, requestedAt, shutdown },
        () => options.store.requestInterrupt(runId, ownerEpoch, requestedAt, shutdown),
        true,
      ),
    'workspace-worker:recoverWorker': ({ replacedEpoch, recoveredAt }) =>
      execute(
        'workspace-worker:recoverWorker',
        { replacedEpoch, recoveredAt },
        () => options.store.recoverWorker(replacedEpoch, recoveredAt),
        true,
      ),
    'workspace-worker:releaseDispatchAfterCleanup': ({ runId, ownerEpoch }) =>
      execute(
        'workspace-worker:releaseDispatchAfterCleanup',
        { runId, ownerEpoch },
        () => options.store.releaseDispatchAfterCleanup(runId, ownerEpoch),
        true,
      ),
    'workspace-worker:releaseRetiredDispatches': ({ ownerEpoch }) =>
      execute(
        'workspace-worker:releaseRetiredDispatches',
        { ownerEpoch },
        () => options.store.releaseRetiredDispatches(ownerEpoch),
        true,
      ),
    'workspace-worker:recordSideChatBringBack': ({ record }) =>
      execute(
        'workspace-worker:recordSideChatBringBack',
        { record },
        () => options.store.recordSideChatBringBack(record),
        true,
      ),
    'workspace-worker:consumeSideChatBringBack': ({ runId, command }) =>
      execute(
        'workspace-worker:consumeSideChatBringBack',
        { runId, command },
        () => options.store.consumeSideChatBringBack(runId, command),
        true,
      ),
    'workspace-worker:readPendingSideChatBringBack': ({ conversationId }) =>
      execute('workspace-worker:readPendingSideChatBringBack', { conversationId }, () =>
        options.store.readPendingSideChatBringBack(conversationId),
      ),
    'workspace-worker:createConversationFork': command =>
      execute(
        'workspace-worker:createConversationFork',
        command,
        () => options.store.createConversationFork(command),
        true,
      ),
    'workspace-worker:readConversationForks': ({ conversationId }) =>
      execute('workspace-worker:readConversationForks', { conversationId }, () =>
        options.store.readConversationForks(conversationId),
      ),
    'workspace-worker:readConversationForkContext': ({ conversationId }) =>
      execute('workspace-worker:readConversationForkContext', { conversationId }, () =>
        options.store.readConversationForkContext(conversationId),
      ),
    'workspace-worker:deleteSideChatTask': command =>
      execute('workspace-worker:deleteSideChatTask', command, () => options.store.deleteSideChatTask(command), true),
    'workspace-worker:acquireOwnerEpoch': ({ recoveredAt }) =>
      execute(
        'workspace-worker:acquireOwnerEpoch',
        { recoveredAt },
        () => options.store.acquireOwnerEpoch(recoveredAt),
        true,
      ),
    'workspace-worker:readWorkspacePayload': ({ reference, afterOffset, limit }) =>
      execute('workspace-worker:readWorkspacePayload', { reference, afterOffset, limit }, () =>
        options.store.readWorkspacePayload(reference, afterOffset, limit),
      ),
    'workspace-worker:pageEvents': ({ afterSequence, limit, throughSequence }) =>
      execute('workspace-worker:pageEvents', { afterSequence, limit, throughSequence }, () =>
        options.store.pageEvents(afterSequence, limit, throughSequence),
      ),
    'workspace-worker:readTaskSnapshot': ({ taskId, runLimit }) =>
      execute('workspace-worker:readTaskSnapshot', { taskId, runLimit }, () =>
        options.store.readTaskSnapshot(taskId, runLimit),
      ),
    'workspace-worker:listProjects': ({ options: pageOptions }) =>
      execute('workspace-worker:listProjects', { options: pageOptions }, () => options.store.listProjects(pageOptions)),
    'workspace-worker:getProject': ({ projectId, options: pageOptions }) =>
      execute('workspace-worker:getProject', { projectId, options: pageOptions }, () =>
        options.store.getProject(projectId, pageOptions),
      ),
    'workspace-worker:readConversationPage': ({
      conversationId,
      afterSequence,
      limit,
      throughSequence,
      direction,
      beforeSequence,
    }) =>
      execute(
        'workspace-worker:readConversationPage',
        { conversationId, afterSequence, limit, throughSequence, direction, beforeSequence },
        () =>
          options.store.readConversationPage(conversationId, afterSequence, limit, throughSequence, {
            direction,
            beforeSequence,
          }),
      ),
    'workspace-worker:listTasks': ({ projectId, options: pageOptions }) =>
      execute('workspace-worker:listTasks', { projectId, options: pageOptions }, () =>
        options.store.listTasks(projectId, pageOptions),
      ),
    'workspace-worker:readTaskDetail': ({ taskId, options: pageOptions }) =>
      execute('workspace-worker:readTaskDetail', { taskId, options: pageOptions }, () =>
        options.store.readTaskDetail(taskId, pageOptions),
      ),
    'workspace-worker:searchPromptConversations': request =>
      execute('workspace-worker:searchPromptConversations', request, () =>
        options.store.searchPromptConversations
          ? options.store.searchPromptConversations(request)
          : Effect.fail(safeError('database-unavailable')),
      ),
    'workspace-worker:listNativeAgentSessions': ({ taskId, options: pageOptions }) =>
      execute('workspace-worker:listNativeAgentSessions', { taskId, options: pageOptions }, () =>
        options.store.listNativeAgentSessions(taskId, pageOptions),
      ),
    'workspace-worker:listPendingRuntimeRequests': ({ taskId, afterSequence, limit }) =>
      execute('workspace-worker:listPendingRuntimeRequests', { taskId, afterSequence, limit }, () =>
        options.store.listPendingRuntimeRequests(taskId, afterSequence, limit),
      ),
    'workspace-worker:recordRequestResponse': command =>
      execute(
        'workspace-worker:recordRequestResponse',
        command,
        () => options.store.recordRequestResponse(command),
        true,
      ),
    'workspace-worker:settleRequestResponse': ({ runId, requestId, outcome }) =>
      execute(
        'workspace-worker:settleRequestResponse',
        { runId, requestId, outcome },
        () => options.store.settleRequestResponse(runId, requestId, outcome),
        true,
      ),
    'workspace-worker:recordSteer': command =>
      execute('workspace-worker:recordSteer', command, () => options.store.recordSteer(command), true),
    'workspace-worker:settleSteer': ({ runId, commandId, outcome }) =>
      execute(
        'workspace-worker:settleSteer',
        { runId, commandId, outcome },
        () => options.store.settleSteer(runId, commandId, outcome),
        true,
      ),
    'workspace-worker:enqueueFollowUp': command =>
      execute('workspace-worker:enqueueFollowUp', command, () => options.store.enqueueFollowUp(command), true),
    'workspace-worker:cancelQueuedFollowUp': ({ conversationId, commandId }) =>
      execute(
        'workspace-worker:cancelQueuedFollowUp',
        { conversationId, commandId },
        () => options.store.cancelQueuedFollowUp(conversationId, commandId),
        true,
      ),
    'workspace-worker:listQueuedFollowUps': ({ conversationId, options: pageOptions }) =>
      execute('workspace-worker:listQueuedFollowUps', { conversationId, options: pageOptions }, () =>
        options.store.listQueuedFollowUps(conversationId, pageOptions),
      ),
    'workspace-worker:listQueuedFollowUpHeads': ({ options: pageOptions }) =>
      execute('workspace-worker:listQueuedFollowUpHeads', { options: pageOptions }, () =>
        options.store.listQueuedFollowUpHeads(pageOptions),
      ),
    'workspace-worker:holdQueuedFollowUps': ({ conversationId, ownerEpoch }) =>
      execute(
        'workspace-worker:holdQueuedFollowUps',
        { conversationId, ownerEpoch },
        () => options.store.holdQueuedFollowUps(conversationId, ownerEpoch),
        true,
      ),
    'workspace-worker:listRequestResponses': ({ taskId, options: pageOptions }) =>
      execute('workspace-worker:listRequestResponses', { taskId, options: pageOptions }, () =>
        options.store.listRequestResponses(taskId, pageOptions),
      ),
    'workspace-worker:listSteerIntents': ({ taskId, options: pageOptions }) =>
      execute('workspace-worker:listSteerIntents', { taskId, options: pageOptions }, () =>
        options.store.listSteerIntents(taskId, pageOptions),
      ),
    'workspace-worker:promoteNextFollowUp': ({ conversationId, command }) =>
      execute(
        'workspace-worker:promoteNextFollowUp',
        { conversationId, command },
        () => options.store.promoteNextFollowUp(conversationId, command),
        true,
      ),
    'workspace-worker:createDelegation': command =>
      execute('workspace-worker:createDelegation', command, () => options.store.createDelegation(command), true),
    'workspace-worker:getDelegation': ({ delegationId }) =>
      execute('workspace-worker:getDelegation', { delegationId }, () => options.store.getDelegation(delegationId)),
    'workspace-worker:getDelegationByChildTask': ({ childTaskId }) =>
      execute('workspace-worker:getDelegationByChildTask', { childTaskId }, () =>
        options.store.getDelegationByChildTask(childTaskId),
      ),
    'workspace-worker:listDelegations': query =>
      execute('workspace-worker:listDelegations', query, () => options.store.listDelegations(query)),
    'workspace-worker:settleDelegation': command =>
      execute('workspace-worker:settleDelegation', command, () => options.store.settleDelegation(command), true),
    'workspace-worker:setDelegationWake': command =>
      execute('workspace-worker:setDelegationWake', command, () => options.store.setDelegationWake(command), true),
    'workspace-worker:setDelegationPendingRequest': command =>
      execute(
        'workspace-worker:setDelegationPendingRequest',
        command,
        () => options.store.setDelegationPendingRequest(command),
        true,
      ),
    'workspace-worker:requestDelegationCancel': ({ delegationId, requestedAt }) =>
      execute(
        'workspace-worker:requestDelegationCancel',
        { delegationId, requestedAt },
        () => options.store.requestDelegationCancel(delegationId, requestedAt),
        true,
      ),
    'workspace-worker:reopenDelegation': command =>
      execute('workspace-worker:reopenDelegation', command, () => options.store.reopenDelegation(command), true),
    'workspace-worker:markDelegationRead': ({ delegationId, readAt }) =>
      execute(
        'workspace-worker:markDelegationRead',
        { delegationId, readAt },
        () => options.store.markDelegationRead(delegationId, readAt),
        true,
      ),
    'workspace-worker:claimOutboxEffects': command =>
      execute('workspace-worker:claimOutboxEffects', command, () => options.store.claimOutboxEffects(command), true),
    'workspace-worker:settleOutboxEffect': command =>
      execute('workspace-worker:settleOutboxEffect', command, () => options.store.settleOutboxEffect(command), true),
    'workspace-worker:readOutboxDueAt': request =>
      execute('workspace-worker:readOutboxDueAt', request, () => options.store.readOutboxDueAt()),
    'workspace-worker:countDeadOutboxEffects': request =>
      execute('workspace-worker:countDeadOutboxEffects', request, () => options.store.countDeadOutboxEffects()),
    'workspace-worker:shutdown': () => Effect.flatMap(WorkspaceWorkerRpcState, state => state.shutdown()),
  })

  return handlers.pipe(Layer.provide(stateLayer))
}

/** `refuseWith` stops requests before they get here. */
const damagedStore = new Proxy({} as WorkspaceStore['Service'], {
  get: () => () => Effect.fail(safeError('database-damaged')),
})

/**
 * Stays up only to answer the handshake with `database-damaged`, so main can tell the user instead
 * of seeing a dead worker.
 */
export const damagedWorkspaceWorkerRpcServerLayer = (onShutdown: Effect.Effect<void, unknown>) =>
  workspaceWorkerRpcServerLayer({ store: damagedStore, onShutdown, refuseWith: 'database-damaged' })
