import { Buffer } from 'node:buffer'
import { isAbsolute } from 'node:path'
import { Worker } from 'node:worker_threads'

import { type NativeTurnAcknowledgement, WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import {
  type SupervisedGeneration,
  SupervisedRpcWorker,
  workerRpcProtocolLayer,
} from '@watchtower/infrastructure/runtime/supervised-rpc-worker'
import {
  WORKSPACE_WORKER_REQUEST_BYTE_CAPACITY,
  WORKSPACE_WORKER_REQUEST_CAPACITY,
  WORKSPACE_WORKER_RESPONSE_BYTE_CAPACITY,
  WorkspaceWorkerRpcGroup,
} from '@watchtower/shared/rpc/workspace-worker'
import type { ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import type { RegisterProjectWithPreparation } from '@watchtower/shared/schemas/workspace-projects'
import type {
  BeginRunCommand,
  CreateTaskCommand,
  DispatchFailureCommand,
  RecordConversationHandoffCommand,
  RecordDriverEventCommand,
  RenameTaskCommand,
  SetTaskArchivedCommand,
  WorkspaceCheckoutPageOptions,
  WorkspaceConversationPage,
  WorkspaceConversationPageReadOptions,
  WorkspaceEntityPageOptions,
  WorkspaceEventPage,
  WorkspaceNativeAgentSessionPage,
  WorkspacePendingRuntimeRequestPage,
  WorkspaceProjectDetail,
  WorkspaceProjectReadPage,
  WorkspaceSnapshot,
  WorkspaceTaskDetail,
  WorkspaceTaskReadPage,
} from '@watchtower/shared/schemas/workspace-store'
import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import { RpcClient, RpcGroup } from 'effect/rpc'
import type { RpcClientError } from 'effect/rpc/RpcClientError'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'
import * as SubscriptionRef from 'effect/SubscriptionRef'

import { listenForWorkspaceWorkerFailures } from './failure-report.js'

const DEFAULT_INITIALIZATION_TIMEOUT_MS = 5_000
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
const DEFAULT_CLOSE_TIMEOUT_MS = 3_000
const NATIVE_WORKER_TERMINATION_BUDGET_MS = 250
const OVERLOAD_RETRY_MS = 10
const TRANSPORT_FAILURE_MESSAGE = 'Workspace storage is unavailable.'
const CLEANUP_FAILURE_MESSAGE = 'Workspace worker cleanup did not complete.'
const REQUEST_LIMIT_MESSAGE = 'Workspace worker request limit exceeded.'
const RESPONSE_LIMIT_MESSAGE = 'Workspace worker response limit exceeded.'
const INVALID_REQUEST_MESSAGE = 'Workspace worker request is invalid.'
const REQUEST_FAILURE_MESSAGE = 'Workspace worker could not complete the request.'

type WorkspaceWorkerRpcClient = RpcClient.FromGroup<typeof WorkspaceWorkerRpcGroup, RpcClientError>
type WorkspaceWorkerRpcDefinition = RpcGroup.Rpcs<typeof WorkspaceWorkerRpcGroup>
type WorkspaceWorkerRpcTag = WorkspaceWorkerRpcDefinition['_tag']

export interface WorkspaceWorkerStoreOptions {
  readonly filename: string
  readonly workerPath: string | URL
  readonly workerFactory?: (workerPath: string | URL, workerData: { readonly filename: string }) => Worker
  readonly initializationTimeoutMs?: number
  readonly requestTimeoutMs?: number
  readonly closeTimeoutMs?: number
}

function transportFailure(): WorkspaceStoreError {
  return new WorkspaceStoreError({ code: 'database-unavailable', message: TRANSPORT_FAILURE_MESSAGE })
}

function cleanupFailure(): WorkspaceStoreError {
  return new WorkspaceStoreError({ code: 'database-unavailable', message: CLEANUP_FAILURE_MESSAGE })
}

function requestLimitFailure(): WorkspaceStoreError {
  return new WorkspaceStoreError({ code: 'database-unavailable', message: REQUEST_LIMIT_MESSAGE })
}

function responseLimitFailure(): WorkspaceStoreError {
  return new WorkspaceStoreError({ code: 'database-unavailable', message: RESPONSE_LIMIT_MESSAGE })
}

function invalidRequestFailure(): WorkspaceStoreError {
  return new WorkspaceStoreError({ code: 'invalid-data', message: INVALID_REQUEST_MESSAGE })
}

function workspaceErrorFromCause(cause: Cause.Cause<unknown>): WorkspaceStoreError {
  const error = Cause.findErrorOption(cause)
  return error._tag === 'Some' && error.value instanceof WorkspaceStoreError ? error.value : transportFailure()
}

/**
 * An `RpcClientError` is a broken protocol and retires the generation. A defect, such as a response
 * its codec rejected, fails only this request: the worker still serves.
 */
function requestErrorFromCause(cause: Cause.Cause<unknown>): WorkspaceStoreError {
  const error = Cause.findErrorOption(cause)
  if (error._tag === 'Some') return error.value instanceof WorkspaceStoreError ? error.value : transportFailure()
  return new WorkspaceStoreError({ code: 'database-unavailable', message: REQUEST_FAILURE_MESSAGE })
}

function byteLength(value: unknown): number {
  const encoded = JSON.stringify(value)
  if (encoded === undefined) return 0
  return Buffer.byteLength(encoded, 'utf8')
}

function withTimeout<A, E>(effect: Effect.Effect<A, E>, timeoutMs: number): Effect.Effect<A, E | WorkspaceStoreError> {
  return Effect.timeoutOrElse(effect, {
    duration: Duration.millis(timeoutMs),
    orElse: () => Effect.fail(transportFailure()),
  })
}

/** An exhausted budget is false. */
function completesWithin(effect: Effect.Effect<unknown, unknown>, budgetMs: number): Effect.Effect<boolean> {
  if (budgetMs <= 0) return Effect.succeed(false)
  return effect.pipe(
    Effect.timeoutOption(Duration.millis(budgetMs)),
    Effect.map(Option.isSome),
    Effect.orElseSucceed(() => false),
  )
}

/**
 * True when the isolate is confirmed gone. Termination starts even when the budget is already
 * spent.
 */
function terminateWithin(worker: Worker, budgetMs: number): Effect.Effect<boolean> {
  return Effect.suspend(() => {
    if (worker.threadId === -1) return Effect.succeed(true)
    let termination: Promise<boolean>
    try {
      termination = worker.terminate().then(
        () => true,
        () => false,
      )
    } catch {
      return Effect.succeed(false)
    }
    return Effect.promise(() => termination).pipe(
      Effect.timeoutOption(Duration.millis(Math.max(0, budgetMs))),
      Effect.map(done => Option.getOrElse(done, () => false) && worker.threadId === -1),
    )
  })
}

interface ResolvedOptions {
  readonly filename: string
  readonly workerPath: string | URL
  readonly workerFactory: WorkspaceWorkerStoreOptions['workerFactory']
  readonly initializationTimeoutMs: number
}

/**
 * The protocol fiber is not scope-owned: when termination cannot be confirmed, joining it could
 * wait forever, so the generation reports a cleanup failure instead.
 */
const openGeneration = (
  options: ResolvedOptions,
): Effect.Effect<SupervisedGeneration<WorkspaceWorkerRpcClient>, WorkspaceStoreError, Scope.Scope> =>
  Effect.gen(function* () {
    const workerData = { filename: options.filename }
    const factory = options.workerFactory
    const worker = yield* Effect.try({
      try: () => (factory ? factory(options.workerPath, workerData) : new Worker(options.workerPath, { workerData })),
      catch: () => transportFailure(),
    })
    const failed = yield* Deferred.make<undefined>()
    const exited = yield* Deferred.make<undefined>()
    const stop = yield* Deferred.make<undefined>()
    const opened = yield* Deferred.make<WorkspaceWorkerRpcClient, WorkspaceStoreError>()

    const onError = (): void => {
      Deferred.doneUnsafe(failed, Exit.succeed(undefined))
    }
    const onExit = (): void => {
      Deferred.doneUnsafe(exited, Exit.succeed(undefined))
      Deferred.doneUnsafe(failed, Exit.succeed(undefined))
    }
    worker.on('error', onError)
    worker.on('exit', onExit)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        worker.off('error', onError)
        worker.off('exit', onExit)
      }),
    )

    const protocol = Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          workerRpcProtocolLayer(worker, { concurrency: WORKSPACE_WORKER_REQUEST_CAPACITY, owner: 'workspace worker' }),
        )
        const client = yield* RpcClient.make(WorkspaceWorkerRpcGroup).pipe(
          Effect.provideService(RpcClient.Protocol, Context.get(context, RpcClient.Protocol)),
        )
        // Settles `opened` at once: closing the protocol ends the worker, whose exit would
        // otherwise be read first as a transport failure.
        yield* client['workspace-worker:ready'](undefined).pipe(
          Effect.tapError(error => (error instanceof WorkspaceStoreError ? Deferred.fail(opened, error) : Effect.void)),
        )
        yield* Deferred.succeed(opened, client)
        yield* Deferred.await(stop)
      }),
    ).pipe(
      Effect.onExit(exit =>
        Effect.andThen(
          Deferred.fail(opened, Exit.isFailure(exit) ? workspaceErrorFromCause(exit.cause) : transportFailure()),
          Deferred.succeed(failed, undefined),
        ),
      ),
    )
    // Not scope-owned on purpose: see openGeneration.
    const protocolFiber = yield* Effect.forkDetach(protocol)

    // Prefers the typed handshake error (a damaged store) over a generic transport failure.
    const startup = yield* Effect.raceFirst(
      Deferred.await(opened),
      Effect.andThen(
        Deferred.await(failed),
        Effect.suspend(() =>
          Deferred.isDoneUnsafe(opened) ? Deferred.await(opened) : Effect.fail(transportFailure()),
        ),
      ),
    ).pipe(Effect.timeoutOption(Duration.millis(options.initializationTimeoutMs)), Effect.exit)

    if (Exit.isFailure(startup) || Option.isNone(startup.value)) {
      const error = Exit.isFailure(startup) ? workspaceErrorFromCause(startup.cause) : transportFailure()
      const startedAt = yield* Clock.currentTimeMillis
      const terminated = yield* terminateWithin(worker, NATIVE_WORKER_TERMINATION_BUDGET_MS)
      yield* Deferred.succeed(stop, undefined)
      const spent = (yield* Clock.currentTimeMillis) - startedAt
      const protocolClosed = yield* completesWithin(
        Fiber.interrupt(protocolFiber),
        NATIVE_WORKER_TERMINATION_BUDGET_MS - spent,
      )
      return yield* Effect.fail(terminated && protocolClosed ? error : cleanupFailure())
    }

    const close = (remaining: Duration.Duration): Effect.Effect<void> =>
      Effect.gen(function* () {
        const startedAt = yield* Clock.currentTimeMillis
        const elapsed = Effect.map(Clock.currentTimeMillis, now => now - startedAt)
        const left = Effect.map(elapsed, spent => Duration.toMillis(remaining) - spent)
        const expired = Duration.toMillis(remaining) <= 0
        if (expired) {
          // The drain and graceful request spent the deadline: terminate first.
          const terminated = yield* terminateWithin(worker, NATIVE_WORKER_TERMINATION_BUDGET_MS)
          if (!terminated) return yield* Effect.die(cleanupFailure())
        }
        yield* Deferred.succeed(stop, undefined)

        let needsForce = expired
        if (!needsForce) needsForce = !(yield* completesWithin(Fiber.await(protocolFiber), yield* left))
        if (!needsForce && worker.threadId !== -1)
          needsForce = !(yield* completesWithin(Deferred.await(exited), yield* left)) && worker.threadId !== -1

        if (needsForce || worker.threadId !== -1) {
          const forceStartedAt = expired ? startedAt : yield* Clock.currentTimeMillis
          const budget = Effect.map(
            Clock.currentTimeMillis,
            now => NATIVE_WORKER_TERMINATION_BUDGET_MS - (now - forceStartedAt),
          )
          const terminated = yield* terminateWithin(worker, yield* budget)
          if (!terminated) return yield* Effect.die(cleanupFailure())
          const interrupted = yield* completesWithin(Fiber.interrupt(protocolFiber), yield* budget)
          if (!interrupted) return yield* Effect.die(cleanupFailure())
        }
      })

    return { client: startup.value.value, failed: Deferred.await(failed), close }
  })

export const WorkspaceWorkerStoreLive = (options: WorkspaceWorkerStoreOptions) =>
  Layer.effect(
    WorkspaceStore,
    Effect.gen(function* () {
      if (!isAbsolute(options.filename)) return yield* Effect.fail(invalidRequestFailure())

      const initializationTimeoutMs = options.initializationTimeoutMs ?? DEFAULT_INITIALIZATION_TIMEOUT_MS
      const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
      const closeTimeoutMs = options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS
      if (
        !Number.isSafeInteger(initializationTimeoutMs) ||
        initializationTimeoutMs <= 0 ||
        !Number.isSafeInteger(requestTimeoutMs) ||
        requestTimeoutMs <= 0 ||
        !Number.isSafeInteger(closeTimeoutMs) ||
        closeTimeoutMs <= 0
      )
        return yield* Effect.fail(invalidRequestFailure())

      yield* listenForWorkspaceWorkerFailures
      const supervised = yield* SupervisedRpcWorker.make({
        spawn: () =>
          openGeneration({
            filename: options.filename,
            workerPath: options.workerPath,
            workerFactory: options.workerFactory,
            initializationTimeoutMs,
          }),
        capacity: WORKSPACE_WORKER_REQUEST_CAPACITY,
        // Extra callers wait for a slot. Their deadline starts when the request is sent, so waiting
        // never reads as a stalled worker.
        overflow: 'wait',
        drainTimeout: Duration.millis(closeTimeoutMs),
        shutdown: client => client['workspace-worker:shutdown'](undefined),
        refused: () => transportFailure(),
      })

      const invoke = <A>(
        tag: WorkspaceWorkerRpcTag,
        payload: unknown,
        operation: (client: WorkspaceWorkerRpcClient) => Effect.Effect<A, unknown>,
      ): Effect.Effect<A, WorkspaceStoreError> =>
        Effect.suspend(() => {
          if (SubscriptionRef.getUnsafe(supervised.status).state !== 'ready') return Effect.fail(transportFailure())

          const rpc = WorkspaceWorkerRpcGroup.requests.get(tag)
          if (!rpc || Schema.decodeUnknownResult(rpc.payloadSchema)(payload)._tag === 'Failure')
            return Effect.fail(invalidRequestFailure())

          let bytes: number
          try {
            bytes = byteLength(payload)
          } catch {
            return Effect.fail(invalidRequestFailure())
          }
          if (bytes > WORKSPACE_WORKER_REQUEST_BYTE_CAPACITY) return Effect.fail(requestLimitFailure())

          return supervised.use(client => {
            const send = Effect.suspend(() => operation(client)).pipe(
              Effect.flatMap(result => {
                try {
                  if (byteLength(result) > WORKSPACE_WORKER_RESPONSE_BYTE_CAPACITY)
                    return Effect.fail(responseLimitFailure())
                } catch {
                  return Effect.fail(responseLimitFailure())
                }
                return Effect.succeed(result)
              }),
              Effect.catchCause(cause =>
                Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.fail(requestErrorFromCause(cause)),
              ),
            )
            // The worker refuses work only while an interrupted request still runs there, so retry.
            return withTimeout(
              send.pipe(
                Effect.retry({
                  while: error => error.code === 'worker-overloaded',
                  schedule: Schedule.spaced(Duration.millis(OVERLOAD_RETRY_MS)),
                }),
              ),
              requestTimeoutMs,
            )
          })
        })

      const store: WorkspaceStore['Service'] = {
        // The worker protocol carries only data, so a missing folder is created here, after the
        // managed-folder check and before the registration.
        registerProject: input =>
          Effect.gen(function* () {
            const prepared = 'prepareDirectory' in input ? (input as RegisterProjectWithPreparation) : null
            let command: typeof input = input
            if (prepared?.prepareDirectory) {
              const { prepareDirectory, ...registration } = prepared
              yield* store.checkUnmanagedProjectPath(registration.mainCheckout.path)
              const path = yield* prepareDirectory
              command = { ...registration, mainCheckout: { ...registration.mainCheckout, path } }
            }
            return yield* invoke('workspace-worker:registerProject', command, client =>
              client['workspace-worker:registerProject'](command),
            )
          }),
        checkUnmanagedProjectPath: path => {
          const payload = { path }
          return invoke('workspace-worker:checkUnmanagedProjectPath', payload, client =>
            client['workspace-worker:checkUnmanagedProjectPath'](payload),
          )
        },
        reserveGitInitialization: (path, reservationId) => {
          const payload = { path, reservationId }
          return invoke('workspace-worker:reserveGitInitialization', payload, client =>
            client['workspace-worker:reserveGitInitialization'](payload),
          )
        },
        releaseGitInitialization: (path, reservationId) => {
          const payload = { path, reservationId }
          return invoke('workspace-worker:releaseGitInitialization', payload, client =>
            client['workspace-worker:releaseGitInitialization'](payload),
          )
        },
        registerCheckout: command =>
          invoke('workspace-worker:registerCheckout', command, client =>
            client['workspace-worker:registerCheckout'](command),
          ),
        createTask: (command: CreateTaskCommand) =>
          invoke('workspace-worker:createTask', command, client => client['workspace-worker:createTask'](command)),
        listActiveCoachRuns: taskId => {
          const payload = { taskId }
          return invoke('workspace-worker:listActiveCoachRuns', payload, client =>
            client['workspace-worker:listActiveCoachRuns'](payload),
          )
        },
        getCoachChat: () =>
          invoke('workspace-worker:getCoachChat', {}, client => client['workspace-worker:getCoachChat']({})),
        purgeCoachChat: taskId => {
          const payload = { taskId }
          return invoke('workspace-worker:purgeCoachChat', payload, client =>
            client['workspace-worker:purgeCoachChat'](payload),
          )
        },
        sweepCoachChats: () =>
          invoke('workspace-worker:sweepCoachChats', {}, client => client['workspace-worker:sweepCoachChats']({})),
        getDirectorChat: () =>
          invoke('workspace-worker:getDirectorChat', {}, client => client['workspace-worker:getDirectorChat']({})),
        readDirectorSettings: () =>
          invoke('workspace-worker:readDirectorSettings', {}, client =>
            client['workspace-worker:readDirectorSettings']({}),
          ),
        saveDirectorSettings: command =>
          invoke('workspace-worker:saveDirectorSettings', command, client =>
            client['workspace-worker:saveDirectorSettings'](command),
          ),
        listDirectorLessons: () =>
          invoke('workspace-worker:listDirectorLessons', {}, client =>
            client['workspace-worker:listDirectorLessons']({}),
          ),
        saveDirectorLesson: lesson =>
          invoke('workspace-worker:saveDirectorLesson', lesson, client =>
            client['workspace-worker:saveDirectorLesson'](lesson),
          ),
        deleteDirectorLesson: lessonId => {
          const payload = { lessonId }
          return invoke('workspace-worker:deleteDirectorLesson', payload, client =>
            client['workspace-worker:deleteDirectorLesson'](payload),
          )
        },
        listDirectorChats: query =>
          invoke('workspace-worker:listDirectorChats', query, client =>
            client['workspace-worker:listDirectorChats'](query),
          ),
        recordDirectorCheck: (directorRunId, runIds) =>
          invoke('workspace-worker:recordDirectorCheck', { directorRunId, runIds }, client =>
            client['workspace-worker:recordDirectorCheck']({ directorRunId, runIds }),
          ),
        listChatActivity: query =>
          invoke('workspace-worker:listChatActivity', query, client =>
            client['workspace-worker:listChatActivity'](query),
          ),
        listDirectorProposals: query =>
          invoke('workspace-worker:listDirectorProposals', query, client =>
            client['workspace-worker:listDirectorProposals'](query),
          ),
        createDirectorProposal: command =>
          invoke('workspace-worker:createDirectorProposal', command, client =>
            client['workspace-worker:createDirectorProposal'](command),
          ),
        approveDirectorProposal: command =>
          invoke('workspace-worker:approveDirectorProposal', command, client =>
            client['workspace-worker:approveDirectorProposal'](command),
          ),
        dismissDirectorProposal: command =>
          invoke('workspace-worker:dismissDirectorProposal', command, client =>
            client['workspace-worker:dismissDirectorProposal'](command),
          ),
        getDirectorReading: runId =>
          invoke('workspace-worker:getDirectorReading', { runId }, client =>
            client['workspace-worker:getDirectorReading']({ runId }),
          ),
        readDirectorLearning: () =>
          invoke('workspace-worker:readDirectorLearning', {}, client =>
            client['workspace-worker:readDirectorLearning']({}),
          ),
        listDirectorUserMessages: query =>
          invoke('workspace-worker:listDirectorUserMessages', query, client =>
            client['workspace-worker:listDirectorUserMessages'](query),
          ),
        startDirectorReading: reading =>
          invoke('workspace-worker:startDirectorReading', reading, client =>
            client['workspace-worker:startDirectorReading'](reading),
          ),
        finishDirectorReading: command =>
          invoke('workspace-worker:finishDirectorReading', command, client =>
            client['workspace-worker:finishDirectorReading'](command),
          ),
        answerDirectorSuggestions: command =>
          invoke('workspace-worker:answerDirectorSuggestions', command, client =>
            client['workspace-worker:answerDirectorSuggestions'](command),
          ),
        listSchedules: () =>
          invoke('workspace-worker:listSchedules', {}, client => client['workspace-worker:listSchedules']({})),
        rearmSchedule: command =>
          invoke('workspace-worker:rearmSchedule', command, client =>
            client['workspace-worker:rearmSchedule'](command),
          ),
        claimSchedule: command =>
          invoke('workspace-worker:claimSchedule', command, client =>
            client['workspace-worker:claimSchedule'](command),
          ),
        getQueuedScheduleRun: runId => {
          const payload = { runId }
          return invoke('workspace-worker:getQueuedScheduleRun', payload, client =>
            client['workspace-worker:getQueuedScheduleRun'](payload),
          )
        },
        settleScheduleRun: command =>
          invoke('workspace-worker:settleScheduleRun', command, client =>
            client['workspace-worker:settleScheduleRun'](command),
          ),
        listAutomations: () =>
          invoke('workspace-worker:listAutomations', {}, client => client['workspace-worker:listAutomations']({})),
        saveAutomation: command =>
          invoke('workspace-worker:saveAutomation', command, client =>
            client['workspace-worker:saveAutomation'](command),
          ),
        deleteAutomation: automationId => {
          const payload = { automationId }
          return invoke('workspace-worker:deleteAutomation', payload, client =>
            client['workspace-worker:deleteAutomation'](payload),
          )
        },
        startAutomation: command =>
          invoke('workspace-worker:startAutomation', command, client =>
            client['workspace-worker:startAutomation'](command),
          ),
        listAutomationRuns: automationId => {
          const payload = { automationId }
          return invoke('workspace-worker:listAutomationRuns', payload, client =>
            client['workspace-worker:listAutomationRuns'](payload),
          )
        },
        renameTask: (command: RenameTaskCommand) =>
          invoke('workspace-worker:renameTask', command, client => client['workspace-worker:renameTask'](command)),
        setTaskArchived: (command: SetTaskArchivedCommand) =>
          invoke('workspace-worker:setTaskArchived', command, client =>
            client['workspace-worker:setTaskArchived'](command),
          ),
        beginRun: (command: BeginRunCommand) =>
          invoke('workspace-worker:beginRun', command, client => client['workspace-worker:beginRun'](command)),
        claimDispatch: (runId, ownerEpoch, claimedAt) => {
          const payload = { runId, ownerEpoch, claimedAt }
          return invoke('workspace-worker:claimDispatch', payload, client =>
            client['workspace-worker:claimDispatch'](payload),
          )
        },
        bindNativeSession: (runId, binding) => {
          const payload = { runId, binding }
          return invoke('workspace-worker:bindNativeSession', payload, client =>
            client['workspace-worker:bindNativeSession'](payload),
          )
        },
        acknowledgeDispatch: (runId, acknowledgement: NativeTurnAcknowledgement) => {
          const payload = { runId, acknowledgement }
          return invoke('workspace-worker:acknowledgeDispatch', payload, client =>
            client['workspace-worker:acknowledgeDispatch'](payload),
          )
        },
        recordDriverEvent: (runId, command: RecordDriverEventCommand) => {
          const payload = { runId, command }
          return invoke('workspace-worker:recordDriverEvent', payload, client =>
            client['workspace-worker:recordDriverEvent'](payload),
          )
        },
        recordConversationHandoff: (runId, command: RecordConversationHandoffCommand) => {
          const payload = { runId, command }
          return invoke('workspace-worker:recordConversationHandoff', payload, client =>
            client['workspace-worker:recordConversationHandoff'](payload),
          )
        },
        failDispatch: (runId, command: DispatchFailureCommand) => {
          const payload = { runId, command }
          return invoke('workspace-worker:failDispatch', payload, client =>
            client['workspace-worker:failDispatch'](payload),
          )
        },
        requestInterrupt: (runId, ownerEpoch, requestedAt, shutdown) => {
          const payload = { runId, ownerEpoch, requestedAt, ...(shutdown ? { shutdown } : {}) }
          return invoke('workspace-worker:requestInterrupt', payload, client =>
            client['workspace-worker:requestInterrupt'](payload),
          )
        },
        recordRequestResponse: command =>
          invoke('workspace-worker:recordRequestResponse', command, client =>
            client['workspace-worker:recordRequestResponse'](command),
          ),
        settleRequestResponse: (runId, requestId, outcome) => {
          const payload = { runId, requestId, outcome }
          return invoke('workspace-worker:settleRequestResponse', payload, client =>
            client['workspace-worker:settleRequestResponse'](payload),
          )
        },
        recordSteer: command =>
          invoke('workspace-worker:recordSteer', command, client => client['workspace-worker:recordSteer'](command)),
        settleSteer: (runId, commandId, outcome) => {
          const payload = { runId, commandId, outcome }
          return invoke('workspace-worker:settleSteer', payload, client =>
            client['workspace-worker:settleSteer'](payload),
          )
        },
        enqueueFollowUp: command =>
          invoke('workspace-worker:enqueueFollowUp', command, client =>
            client['workspace-worker:enqueueFollowUp'](command),
          ),
        cancelQueuedFollowUp: (conversationId, commandId) => {
          const payload = { conversationId, commandId }
          return invoke('workspace-worker:cancelQueuedFollowUp', payload, client =>
            client['workspace-worker:cancelQueuedFollowUp'](payload),
          )
        },
        listQueuedFollowUps: (conversationId, options) => {
          const payload = { conversationId, options }
          return invoke('workspace-worker:listQueuedFollowUps', payload, client =>
            client['workspace-worker:listQueuedFollowUps'](payload),
          )
        },
        listQueuedFollowUpHeads: options => {
          const payload = { options }
          return invoke('workspace-worker:listQueuedFollowUpHeads', payload, client =>
            client['workspace-worker:listQueuedFollowUpHeads'](payload),
          )
        },
        holdQueuedFollowUps: (conversationId, ownerEpoch) => {
          const payload = { conversationId, ownerEpoch }
          return invoke('workspace-worker:holdQueuedFollowUps', payload, client =>
            client['workspace-worker:holdQueuedFollowUps'](payload),
          )
        },
        listRequestResponses: (taskId, options) => {
          const payload = { taskId, options }
          return invoke('workspace-worker:listRequestResponses', payload, client =>
            client['workspace-worker:listRequestResponses'](payload),
          )
        },
        listSteerIntents: (taskId, options) => {
          const payload = { taskId, options }
          return invoke('workspace-worker:listSteerIntents', payload, client =>
            client['workspace-worker:listSteerIntents'](payload),
          )
        },
        promoteNextFollowUp: (conversationId, command) => {
          const payload = { conversationId, command }
          return invoke('workspace-worker:promoteNextFollowUp', payload, client =>
            client['workspace-worker:promoteNextFollowUp'](payload),
          )
        },
        recoverWorker: (replacedEpoch, recoveredAt) => {
          const payload = { replacedEpoch, recoveredAt }
          return invoke('workspace-worker:recoverWorker', payload, client =>
            client['workspace-worker:recoverWorker'](payload),
          )
        },
        releaseDispatchAfterCleanup: (runId, ownerEpoch) => {
          const payload = { runId, ownerEpoch }
          return invoke('workspace-worker:releaseDispatchAfterCleanup', payload, client =>
            client['workspace-worker:releaseDispatchAfterCleanup'](payload),
          )
        },
        releaseRetiredDispatches: ownerEpoch => {
          const payload = { ownerEpoch }
          return invoke('workspace-worker:releaseRetiredDispatches', payload, client =>
            client['workspace-worker:releaseRetiredDispatches'](payload),
          )
        },
        recordSideChatBringBack: record => {
          const payload = { record }
          return invoke('workspace-worker:recordSideChatBringBack', payload, client =>
            client['workspace-worker:recordSideChatBringBack'](payload),
          )
        },
        consumeSideChatBringBack: (runId, command) => {
          const payload = { runId, command }
          return invoke('workspace-worker:consumeSideChatBringBack', payload, client =>
            client['workspace-worker:consumeSideChatBringBack'](payload),
          )
        },
        readPendingSideChatBringBack: conversationId => {
          const payload = { conversationId }
          return invoke('workspace-worker:readPendingSideChatBringBack', payload, client =>
            client['workspace-worker:readPendingSideChatBringBack'](payload),
          )
        },
        createConversationFork: command =>
          invoke('workspace-worker:createConversationFork', command, client =>
            client['workspace-worker:createConversationFork'](command),
          ),
        readConversationForks: conversationId => {
          const payload = { conversationId }
          return invoke('workspace-worker:readConversationForks', payload, client =>
            client['workspace-worker:readConversationForks'](payload),
          )
        },
        readConversationForkContext: conversationId => {
          const payload = { conversationId }
          return invoke('workspace-worker:readConversationForkContext', payload, client =>
            client['workspace-worker:readConversationForkContext'](payload),
          )
        },
        deleteSideChatTask: command =>
          invoke('workspace-worker:deleteSideChatTask', command, client =>
            client['workspace-worker:deleteSideChatTask'](command),
          ),
        acquireOwnerEpoch: recoveredAt => {
          const payload = { recoveredAt }
          return invoke('workspace-worker:acquireOwnerEpoch', payload, client =>
            client['workspace-worker:acquireOwnerEpoch'](payload),
          )
        },
        readWorkspacePayload: (reference, afterOffset, limit) => {
          const payload = { reference, afterOffset, limit }
          return invoke('workspace-worker:readWorkspacePayload', payload, client =>
            client['workspace-worker:readWorkspacePayload'](payload),
          )
        },
        pageEvents: (afterSequence, limit, throughSequence): Effect.Effect<WorkspaceEventPage, WorkspaceStoreError> => {
          const payload = { afterSequence, limit, throughSequence }
          return invoke('workspace-worker:pageEvents', payload, client =>
            client['workspace-worker:pageEvents'](payload),
          )
        },
        createDelegation: command =>
          invoke('workspace-worker:createDelegation', command, client =>
            client['workspace-worker:createDelegation'](command),
          ),
        getDelegation: delegationId => {
          const payload = { delegationId }
          return invoke('workspace-worker:getDelegation', payload, client =>
            client['workspace-worker:getDelegation'](payload),
          )
        },
        getDelegationByChildTask: childTaskId => {
          const payload = { childTaskId }
          return invoke('workspace-worker:getDelegationByChildTask', payload, client =>
            client['workspace-worker:getDelegationByChildTask'](payload),
          )
        },
        listDelegations: query =>
          invoke('workspace-worker:listDelegations', query, client =>
            client['workspace-worker:listDelegations'](query),
          ),
        settleDelegation: command =>
          invoke('workspace-worker:settleDelegation', command, client =>
            client['workspace-worker:settleDelegation'](command),
          ),
        setDelegationWake: command =>
          invoke('workspace-worker:setDelegationWake', command, client =>
            client['workspace-worker:setDelegationWake'](command),
          ),
        setDelegationPendingRequest: command =>
          invoke('workspace-worker:setDelegationPendingRequest', command, client =>
            client['workspace-worker:setDelegationPendingRequest'](command),
          ),
        requestDelegationCancel: (delegationId, requestedAt) => {
          const payload = { delegationId, requestedAt }
          return invoke('workspace-worker:requestDelegationCancel', payload, client =>
            client['workspace-worker:requestDelegationCancel'](payload),
          )
        },
        reopenDelegation: command =>
          invoke('workspace-worker:reopenDelegation', command, client =>
            client['workspace-worker:reopenDelegation'](command),
          ),
        markDelegationRead: (delegationId, readAt) => {
          const payload = { delegationId, readAt }
          return invoke('workspace-worker:markDelegationRead', payload, client =>
            client['workspace-worker:markDelegationRead'](payload),
          )
        },
        claimOutboxEffects: command =>
          invoke('workspace-worker:claimOutboxEffects', command, client =>
            client['workspace-worker:claimOutboxEffects'](command),
          ),
        settleOutboxEffect: command =>
          invoke('workspace-worker:settleOutboxEffect', command, client =>
            client['workspace-worker:settleOutboxEffect'](command),
          ),
        readOutboxDueAt: () =>
          invoke('workspace-worker:readOutboxDueAt', {}, client => client['workspace-worker:readOutboxDueAt']({})),
        countDeadOutboxEffects: () =>
          invoke('workspace-worker:countDeadOutboxEffects', {}, client =>
            client['workspace-worker:countDeadOutboxEffects']({}),
          ),
        readTaskSnapshot: (taskId, runLimit): Effect.Effect<WorkspaceSnapshot, WorkspaceStoreError> => {
          const payload = { taskId, runLimit }
          return invoke('workspace-worker:readTaskSnapshot', payload, client =>
            client['workspace-worker:readTaskSnapshot'](payload),
          )
        },
        listProjects: (options): Effect.Effect<WorkspaceProjectReadPage, WorkspaceStoreError> => {
          const payload = { options }
          return invoke('workspace-worker:listProjects', payload, client =>
            client['workspace-worker:listProjects'](payload),
          )
        },
        getProject: (
          projectId: ProjectId,
          options?: WorkspaceCheckoutPageOptions,
        ): Effect.Effect<WorkspaceProjectDetail, WorkspaceStoreError> => {
          const payload = { projectId, options }
          return invoke('workspace-worker:getProject', payload, client =>
            client['workspace-worker:getProject'](payload),
          )
        },
        readConversationPage: (
          conversationId,
          afterSequence,
          limit,
          throughSequence,
          paging?: WorkspaceConversationPageReadOptions,
        ): Effect.Effect<WorkspaceConversationPage, WorkspaceStoreError> => {
          const payload = { conversationId, afterSequence, limit, throughSequence, ...(paging ?? {}) }
          return invoke('workspace-worker:readConversationPage', payload, client =>
            client['workspace-worker:readConversationPage'](payload),
          )
        },
        listTasks: (
          projectId: ProjectId,
          options?: WorkspaceEntityPageOptions,
        ): Effect.Effect<WorkspaceTaskReadPage, WorkspaceStoreError> => {
          const payload = { projectId, options }
          return invoke('workspace-worker:listTasks', payload, client => client['workspace-worker:listTasks'](payload))
        },
        searchPromptConversations: request =>
          invoke('workspace-worker:searchPromptConversations', request, client =>
            client['workspace-worker:searchPromptConversations'](request),
          ),
        readTaskDetail: (
          taskId: TaskId,
          options?: WorkspaceEntityPageOptions,
        ): Effect.Effect<WorkspaceTaskDetail, WorkspaceStoreError> => {
          const payload = { taskId, options }
          return invoke('workspace-worker:readTaskDetail', payload, client =>
            client['workspace-worker:readTaskDetail'](payload),
          )
        },
        listNativeAgentSessions: (
          taskId: TaskId,
          options?: WorkspaceEntityPageOptions,
        ): Effect.Effect<WorkspaceNativeAgentSessionPage, WorkspaceStoreError> => {
          const payload = { taskId, options }
          return invoke('workspace-worker:listNativeAgentSessions', payload, client =>
            client['workspace-worker:listNativeAgentSessions'](payload),
          )
        },
        listPendingRuntimeRequests: (
          taskId: TaskId,
          afterSequence: number,
          limit: number,
        ): Effect.Effect<WorkspacePendingRuntimeRequestPage, WorkspaceStoreError> => {
          const payload = { taskId, afterSequence, limit }
          return invoke('workspace-worker:listPendingRuntimeRequests', payload, client =>
            client['workspace-worker:listPendingRuntimeRequests'](payload),
          )
        },
      }

      return WorkspaceStore.of(store)
    }),
  )
