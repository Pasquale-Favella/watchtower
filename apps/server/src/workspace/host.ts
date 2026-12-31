import { ChatMessageService } from '@watchtower/core/application/commands/chat-message-service'
import {
  DelegationService,
  type DelegationServiceOptions,
} from '@watchtower/core/application/commands/delegation-service'
import { DirectorService } from '@watchtower/core/application/commands/director-service'
import { ExecutionService, ExecutionServiceError } from '@watchtower/core/application/commands/execution-service'
import { DelegationCoordinator } from '@watchtower/core/application/execution/delegation-coordinator'
import { makeOutboxDispatcher, type OutboxDispatcher } from '@watchtower/core/application/execution/outbox-dispatcher'
import { queuedHeadDisposition } from '@watchtower/core/application/execution/queued-follow-up'
import { shutdownBudget } from '@watchtower/core/application/execution/shutdown-budget'
import { makeAutomationRunner } from '@watchtower/core/application/scheduling/automation-runner'
import { makeScheduleRunner } from '@watchtower/core/application/scheduling/schedule-runner'
import { makeScheduler, type Scheduler } from '@watchtower/core/application/scheduling/scheduler'
import type { AgentMcpEndpoint, AgentSessionContext } from '@watchtower/core/ports/agent-driver'
import {
  type AgentDriverFailure,
  InvalidDriverStateError,
  isAgentDriverFailure,
} from '@watchtower/core/ports/agent-driver'
import { AgentDriverRegistry } from '@watchtower/core/ports/agent-driver-registry'
import { CheckoutResolver } from '@watchtower/core/ports/checkout-resolver'
import { HarnessConnectionResolutionError, HarnessConnectionResolver } from '@watchtower/core/ports/harness-connections'
import { HarnessInstallationGate } from '@watchtower/core/ports/harness-maintenance'
import { IdGenerator } from '@watchtower/core/ports/id-generator'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import type { HarnessConnectionCatalog } from '@watchtower/infrastructure/agent-harnesses/connection-catalog'
import { logCodeFor, safeLogOperationalEvent } from '@watchtower/infrastructure/logging/operational-log'
import { IdGeneratorLive } from '@watchtower/infrastructure/platform/id-generator-live'
import type { DamagedDatabaseInfo } from '@watchtower/shared/schemas/damaged-database'
import { type AgentPromptCatalog, DEFAULT_AGENT_ACCESS_MODE } from '@watchtower/shared/schemas/execution'
import type { HarnessConnection } from '@watchtower/shared/schemas/harness-connections'
import { harnessKindSchema } from '@watchtower/shared/schemas/harness-settings'
import type { AgentRunId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceConnection } from '@watchtower/shared/schemas/workspace-connections'
import type { WorkspaceConnectionInspection } from '@watchtower/shared/schemas/workspace-connections'
import { WORKSPACE_DATABASE_DAMAGED, WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Cache from 'effect/Cache'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import type * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Path from 'effect/Path'
import type * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'
import * as Schema from 'effect/Schema'
import * as Scope from 'effect/Scope'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'

import { acquireDirectorMcp } from '../director/director-mcp.js'
import { acquireOrchestratorMcp, type OrchestrationRunner } from '../orchestrator/orchestrator-mcp.js'
import { ShutdownGate } from '../shutdown-gate.js'
import { withChatActivitySignal } from './chat-activity-signal.js'
import { COACH_PROJECT_ID, sweepCoachChats } from './coach-project.js'
import { computerTimeZone } from './computer-time-zone.js'
import {
  ConnectionInspectionError,
  discoverWorkspacePromptCatalog,
  inspectWorkspaceConnection,
} from './connection-inspection.js'
import { DIRECTOR_CHECKOUT_ID, DIRECTOR_PROJECT_ID, ensureDirectorProject } from './director-project.js'
import { withEventWatermark } from './event-watermark.js'
import { OUTBOX_WRITES, SCHEDULE_WRITES, withWriteSignal } from './outbox-signal.js'
import type { WorkspaceWorkerSupervisorOptions } from './supervisor.js'
import { WorkspaceWorkerSupervisor, WorkspaceWorkerSupervisorLive } from './supervisor.js'

const NO_ORCHESTRATOR: ReadonlySet<string> = new Set([COACH_PROJECT_ID, DIRECTOR_PROJECT_ID])
const UNAVAILABLE = 'Workspace execution is unavailable until owned resources are confirmed closed.'
const callerOf = (context: AgentSessionContext, runId: AgentRunId) => ({
  projectId: context.projectId,
  taskId: context.taskId,
  conversationId: context.conversationId,
  runId,
  accessMode: context.accessMode ?? DEFAULT_AGENT_ACCESS_MODE,
})
const isHarnessKind = Schema.is(harnessKindSchema)

export class WorkspaceHostError extends Schema.TaggedError<WorkspaceHostError>()('WorkspaceHostError', {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export interface WorkspaceHostOptions extends WorkspaceWorkerSupervisorOptions {
  readonly enrichPrompt?: import('@watchtower/core/application/commands/execution-service').ExecutionServiceOptions['enrichPrompt']
  readonly prepareSession?: import('@watchtower/core/application/commands/execution-service').ExecutionServiceOptions['prepareSession']
  /** Called for Antigravity and ACP registry instances only. */
  readonly trackInstanceSession?: (
    instanceId: string,
    stop: Effect.Effect<void, unknown>,
  ) => Effect.Effect<void, AgentDriverFailure, Scope.Scope>
  readonly resolveAttachments?: import('@watchtower/core/application/commands/execution-service').ExecutionServiceOptions['resolveAttachments']
  readonly loadConnections?: () => Effect.Effect<ReadonlyArray<HarnessConnection>, unknown>
  /** Loads the execution definitions and their renderer-safe catalog rows together. */
  readonly loadConnectionCatalog?: () => Effect.Effect<HarnessConnectionCatalog, unknown>
  readonly loadDrivers?: () => Effect.Effect<AgentDriverRegistry['Service'], unknown>
  readonly loadCheckoutResolver?: () => Effect.Effect<CheckoutResolver['Service'], unknown>
  readonly runtimeExecutable?: string
  readonly orchestratorStdio?: (endpoint: {
    readonly url: string
    readonly token: string
  }) => NonNullable<AgentMcpEndpoint['stdio']>
  readonly directorStdio?: (endpoint: {
    readonly url: string
    readonly token: string
  }) => NonNullable<AgentMcpEndpoint['stdio']>
  /** The folder of the hidden Director project. Absent means Director cannot start a check. */
  readonly directorDirectory?: string
  /** Absent means worktrees are unavailable. */
  readonly createWorktree?: DelegationServiceOptions['createWorktree']
  /** Absent means no orchestrator endpoint is attached. */
  readonly runOrchestration?: OrchestrationRunner
  readonly schedulesAfterOpenMs?: number
  readonly closeDeadlineMs?: number
  readonly connectionInspectionDeadlineMs?: number
  readonly connectionCleanupDeadlineMs?: number
  /** Never prewarms when absent, so tests stay deterministic. */
  readonly prewarmDelay?: Duration.Input
}

/** How long a successful connection inspection is reused. */
const INSPECTION_TTL = '10 minutes'
const PROMPT_CATALOG_TTL = '5 minutes'
/** One per connection and workspace folder. */
const PROMPT_CATALOG_CAPACITY = 64

type SupervisorContext = Context.Context<WorkspaceWorkerSupervisor>
type Execution = ExecutionService['Service']

interface OwnedExecution {
  readonly ownerEpoch: number
  readonly service: Execution
  readonly delegations: DelegationService['Service']
  readonly director: DirectorService['Service']
  readonly outbox: OutboxDispatcher
  readonly scope: Scope.Closeable
  // eslint-disable-next-line watchtower-effect/no-fiber-collection -- each lease is forked into `scope`, which the last lease to finish closes during retirement; a FiberSet would close with its own scope instead.
  readonly leases: Set<Fiber.Fiber<unknown, unknown>>
  retiring: boolean
  retirementFailure?: ExecutionServiceError
}

export class WorkspaceHost extends Context.Service<
  WorkspaceHost,
  {
    readonly store: WorkspaceStore['Service']
    /** The first opening failure is sticky; retry requires a new application host. */
    readonly ensureOpen: Effect.Effect<void, WorkspaceStoreError, ChildProcessSpawner.ChildProcessSpawner>
    readonly withExecution: <A, E, R>(
      use: (
        execution: Execution,
        ownerEpoch: number,
        delegations: DelegationService['Service'],
        director: DirectorService['Service'],
      ) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<
      A,
      E | WorkspaceHostError | WorkspaceStoreError | ExecutionServiceError | HarnessConnectionResolutionError,
      R | ChildProcessSpawner.ChildProcessSpawner
    >
    readonly eventHighWatermark: SubscriptionRef.SubscriptionRef<number>
    /** Moves when a chat starts, stops or asks something, never while it only writes. */
    readonly chatActivity: SubscriptionRef.SubscriptionRef<number>
    /**
     * Counts Runs whose worker ended (settled, released or failed). A wait for a Run to stop reads it before checking
     * the store and waits for it to move, so no end is missed.
     */
    readonly finishedRuns: SubscriptionRef.SubscriptionRef<number>
    /** Outbox entries settled `dead`; each new one is also an Operational log record. */
    readonly deadOutboxEntries: SubscriptionRef.SubscriptionRef<number>
    readonly status: SubscriptionRef.SubscriptionRef<WorkspaceHostStatus>
  }
>()('watchtower/server/WorkspaceHost') {}

type ConnectionFailure =
  WorkspaceHostError | ConnectionInspectionError | HarnessConnectionResolutionError | AgentDriverFailure

/** Lazy: reading it opens neither the workspace worker nor ExecutionService. */
export class WorkspaceConnections extends Context.Service<
  WorkspaceConnections,
  {
    readonly list: Effect.Effect<ReadonlyArray<WorkspaceConnection>, WorkspaceHostError>
    readonly invalidate: Effect.Effect<void>
    readonly reInspect: Effect.Effect<void, WorkspaceHostError, ChildProcessSpawner.ChildProcessSpawner>
    /** Already observed facts, read without starting a native catalog probe. */
    readonly observedInspections: Effect.Effect<ReadonlyArray<WorkspaceConnectionInspection>>
    readonly inspect: (
      connectionId: string,
      request?: { readonly refresh?: boolean },
    ) => Effect.Effect<WorkspaceConnectionInspection, ConnectionFailure, ChildProcessSpawner.ChildProcessSpawner>
    /**
     * Runs in the background so model choices are ready when a picker opens; a picker opened earlier inspects its own
     * connection at once. A no-op without `prewarmDelay`.
     */
    readonly prewarm: Effect.Effect<void, never, ChildProcessSpawner.ChildProcessSpawner>
  }
>()('watchtower/server/WorkspaceConnections') {}

export class WorkspacePromptCatalogs extends Context.Service<
  WorkspacePromptCatalogs,
  {
    readonly discover: (
      connectionId: string,
      workspacePath: string,
    ) => Effect.Effect<AgentPromptCatalog, ConnectionFailure, ChildProcessSpawner.ChildProcessSpawner>
  }
>()('watchtower/server/WorkspacePromptCatalogs') {}

export interface WorkspaceHostStatus {
  readonly state: 'not-started' | 'opening' | 'ready' | 'replacing' | 'unavailable' | 'stopped'
  readonly ownerEpoch: number | undefined
  /** The store file is damaged; the user moves it aside or restores a backup. */
  readonly damaged?: DamagedDatabaseInfo
}

function unavailableStore(message = 'Workspace storage is unavailable.'): WorkspaceStoreError {
  return new WorkspaceStoreError({ code: 'database-unavailable', message })
}

/** An overdue schedule must not compete with the launch, nor act before the user sees what the last session left. */
const SCHEDULES_AFTER_OPEN_MS = 60_000

const closedExecution = () =>
  new ExecutionServiceError({ reason: 'service-stopped', message: UNAVAILABLE, nativeCleanup: 'unconfirmed' })

/**
 * An active Delegation, or an outbox entry still owed (a wake, a follow-up pump), means the last app session ended
 * before its recovery ran.
 */
const delegationRecoveryDue = (store: WorkspaceStore['Service']) =>
  Effect.all([store.listDelegations({ activeOnly: true, limit: 1 }), store.readOutboxDueAt()]).pipe(
    Effect.map(([active, outboxDueAt]) => active.items.length > 0 || outboxDueAt !== null),
    Effect.catch(() => Effect.succeed(true)),
  )

/** Inert at acquisition: the host's child application scope is opened on demand. */
export const WorkspaceHostLive = (options: WorkspaceHostOptions) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const appScope = yield* Scope.Scope
      const filesystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const installationGate = yield* Effect.serviceOption(HarnessInstallationGate)
      const shutdownGate = yield* Effect.serviceOption(ShutdownGate)
      // Inspections start agent processes: the quit interrupts one in flight and refuses new ones.
      const untilQuit = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
        Option.isSome(shutdownGate) ? shutdownGate.value.guard(effect) : effect
      const closeDeadlineMs = options.closeDeadlineMs ?? 10_000
      const gate = yield* Semaphore.make(1)
      const executionGate = yield* Semaphore.make(1)
      const eventHighWatermark = yield* SubscriptionRef.make(0)
      const chatActivity = yield* SubscriptionRef.make(0)
      const finishedRuns = yield* SubscriptionRef.make(0)
      const deadOutboxEntries = yield* SubscriptionRef.make(0)
      const status = yield* SubscriptionRef.make<WorkspaceHostStatus>({ state: 'not-started', ownerEpoch: undefined })
      const damaged: DamagedDatabaseInfo = { store: 'workspace', filename: options.filename }
      const damagedStatus: WorkspaceHostStatus = { state: 'unavailable', ownerEpoch: undefined, damaged }
      const unavailableStatus: WorkspaceHostStatus = { state: 'unavailable', ownerEpoch: undefined }
      const advanceEventWatermark = (store: WorkspaceStore['Service']) =>
        store.pageEvents(0, 1).pipe(
          Effect.tap(page => SubscriptionRef.update(eventHighWatermark, value => Math.max(value, page.highWatermark))),
          Effect.asVoid,
          Effect.catchCause(() => Effect.void),
        )
      let hostScope: Scope.Closeable | undefined
      let supervisor: WorkspaceWorkerSupervisor['Service'] | undefined
      let supervisorContext: SupervisorContext | undefined
      let openFailure: WorkspaceStoreError | undefined
      let execution: OwnedExecution | undefined
      let driverRegistry: AgentDriverRegistry['Service'] | undefined
      let loadingDrivers:
        | Effect.Effect<AgentDriverRegistry['Service'], WorkspaceHostError, ChildProcessSpawner.ChildProcessSpawner>
        | undefined
      let checkoutResolver: CheckoutResolver['Service'] | undefined
      let opening: Deferred.Deferred<SupervisorContext, WorkspaceStoreError> | undefined
      let queuedRecoveryEpoch: number | undefined
      let stopped = false
      /** Store writes made through the host signal it after they commit. */
      let outboxDispatcher: OutboxDispatcher | undefined
      let schedulesOpen = false
      const signalOutbox = Effect.suspend(() => outboxDispatcher?.wake ?? Effect.void)
      const adaptStore = (store: WorkspaceStore['Service']) =>
        withWriteSignal(
          withWriteSignal(
            withChatActivitySignal(
              withEventWatermark(store, advanceEventWatermark(store)),
              SubscriptionRef.update(chatActivity, revision => revision + 1),
            ),
            OUTBOX_WRITES,
            signalOutbox,
          ),
          SCHEDULE_WRITES,
          Effect.suspend(() => (schedulesOpen ? scheduler.wake : Effect.void)),
        )

      const retireExecution = Effect.fn('WorkspaceHost.retireExecution')(function* () {
        const owned = execution
        if (!owned) return
        if (owned.retirementFailure) return yield* owned.retirementFailure
        const startedAt = yield* Clock.currentTimeMillis
        // The outbox stops first, inside the forced-fiber share of the shutdown budget, so no handler starts work the
        // execution service is about to refuse. An entry it interrupts stays claimed; the next owner releases it.
        if (outboxDispatcher === owned.outbox) outboxDispatcher = undefined
        yield* owned.outbox.stop.pipe(Effect.timeoutOption(shutdownBudget(closeDeadlineMs).forcedFiberMs))
        const shutdown = yield* Effect.exit(owned.service.stopAll())
        owned.retiring = true
        const remainingMs = Math.max(1, closeDeadlineMs - ((yield* Clock.currentTimeMillis) - startedAt))
        const released = yield* Effect.exit(Fiber.interruptAll(owned.leases).pipe(Effect.timeoutOption(remainingMs)))
        if (Exit.isFailure(released) || Option.isNone(released.value)) {
          owned.retirementFailure = new ExecutionServiceError({
            reason: 'background-failure',
            message: 'Execution epoch leases could not be confirmed retired before the shutdown deadline',
            nativeCleanup: 'unconfirmed',
            ...(Exit.isFailure(released) ? { cause: released.cause } : {}),
          })
          return yield* owned.retirementFailure
        }
        yield* Scope.close(owned.scope, Exit.void)
        if (
          Exit.isSuccess(shutdown) ||
          shutdown.cause.reasons.some(reason => reason._tag === 'Fail' && reason.error.nativeCleanup === 'confirmed')
        )
          execution = undefined
        if (Exit.isFailure(shutdown)) return yield* Effect.failCause(shutdown.cause)
      })

      const openApplication = Effect.fn('WorkspaceHost.openApplication')(function* () {
        yield* SubscriptionRef.set(status, { state: 'opening', ownerEpoch: undefined })
        const scope = yield* Scope.make()
        hostScope = scope
        const layer = WorkspaceWorkerSupervisorLive({
          ...options,
          beforeReplace: () =>
            executionGate.withPermit(retireExecution()).pipe(
              Effect.catch(error => (error.nativeCleanup === 'confirmed' ? Effect.void : Effect.fail(error))),
              Effect.andThen(() => options.beforeReplace?.() ?? Effect.void),
            ),
        })
        const context = yield* Layer.buildWithScope(layer, scope)
        const current = Context.get(context, WorkspaceWorkerSupervisor)
        const opened = yield* SubscriptionRef.get(current.status)
        if (opened.state !== 'ready') {
          yield* Scope.close(scope, Exit.void)
          yield* SubscriptionRef.set(status, opened.damaged ? damagedStatus : unavailableStatus)
          return yield* opened.damaged
            ? new WorkspaceStoreError({ code: 'database-damaged', message: WORKSPACE_DATABASE_DAMAGED })
            : unavailableStore()
        }
        // Coach chats are ephemeral: any left by the last app session go before the context is published. A failed
        // sweep keeps the leftover chat instead of failing Workspace.
        yield* sweepCoachChats(current.store).pipe(
          Effect.catch(error =>
            Effect.sync(() =>
              safeLogOperationalEvent('warn', 'workspace.coach-sweep', { outcome: 'failed', code: logCodeFor(error) }),
            ),
          ),
        )
        supervisor = current
        // Recovery completes before the context is published, so no caller reads a Delegation that is still queued
        // after its Run ended.
        if (yield* delegationRecoveryDue(current.store))
          yield* executionGate.withPermit(executionFor(context).pipe(Effect.catch(() => Effect.void)))
        supervisorContext = context
        const refreshStatus = Effect.gen(function* () {
          if (stopped) return
          const workerStatus = yield* SubscriptionRef.get(current.status)
          const ownerEpoch = yield* SubscriptionRef.get(current.ownerEpoch)
          const state: WorkspaceHostStatus['state'] = workerStatus.state === 'starting' ? 'opening' : workerStatus.state
          yield* SubscriptionRef.set(status, workerStatus.damaged ? damagedStatus : { state, ownerEpoch })
        })
        const syncHighWatermark = advanceEventWatermark(current.store)
        yield* Effect.forkIn(
          Stream.runForEach(SubscriptionRef.changes(current.status), workerStatus =>
            workerStatus.state === 'ready' ? Effect.andThen(syncHighWatermark, refreshStatus) : refreshStatus,
          ),
          appScope,
        )
        yield* Effect.forkIn(
          Stream.runForEach(SubscriptionRef.changes(current.ownerEpoch), () => refreshStatus),
          appScope,
        )
        yield* Effect.andThen(syncHighWatermark, refreshStatus)
      })

      const getSupervisor = Effect.fn('WorkspaceHost.getSupervisor')(function* () {
        if (stopped) return yield* unavailableStore('Workspace host is stopped.')
        if (supervisorContext) return supervisorContext
        if (openFailure) return yield* Effect.fail(openFailure)
        const pending = yield* gate.withPermit(
          Effect.gen(function* () {
            if (stopped || supervisorContext || openFailure) return undefined
            if (!opening) {
              const deferred = yield* Deferred.make<SupervisorContext, WorkspaceStoreError>()
              opening = deferred
              yield* Effect.forkIn(
                Effect.flatMap(openApplication(), () =>
                  supervisorContext ? Effect.succeed(supervisorContext) : Effect.fail(unavailableStore()),
                ).pipe(
                  Effect.tapError(error =>
                    Effect.gen(function* () {
                      openFailure = error
                      if (error.code === 'database-damaged')
                        safeLogOperationalEvent('error', 'workspace.open', {
                          outcome: 'failed',
                          code: 'database-damaged',
                          file: options.filename,
                          label: 'move the file and its -wal and -shm files aside, or restore a backup',
                        })
                      if (!stopped)
                        yield* SubscriptionRef.set(
                          status,
                          error.code === 'database-damaged' ? damagedStatus : unavailableStatus,
                        )
                    }),
                  ),
                  Effect.exit,
                  Effect.flatMap(exit => Deferred.done(deferred, exit)),
                ),
                appScope,
              )
            }
            return opening
          }),
        )
        if (supervisorContext) return supervisorContext
        if (openFailure) return yield* Effect.fail(openFailure)
        if (!pending) return yield* Effect.fail(unavailableStore())
        return yield* Deferred.await(pending)
      })

      const resolverOptions = (catalog: HarnessConnectionCatalog) => ({
        runtimeExecutable: options.runtimeExecutable,
        launchSettings: catalog.launchSettings,
      })
      const catalogLoad = Effect.suspend(
        (): Effect.Effect<HarnessConnectionCatalog, unknown> =>
          options.loadConnectionCatalog?.() ??
          (options.loadConnections?.() ?? Effect.succeed([])).pipe(
            Effect.map(connections => ({ connections, rows: [] })),
          ),
      ).pipe(
        Effect.mapError(
          cause => new WorkspaceHostError({ message: 'Harness connections could not be loaded.', cause }),
        ),
        Effect.flatMap(catalog =>
          Effect.cached(
            Effect.scoped(Layer.build(HarnessConnectionResolver.layer(catalog.connections, resolverOptions(catalog)))),
          ).pipe(Effect.map(resolveContext => ({ ...catalog, resolveContext }))),
        ),
      )
      // Replacing the memo detaches an in-flight load from the new catalog.
      const makeCatalogCache = Effect.cachedWithTTL(catalogLoad, exit => (Exit.isSuccess(exit) ? Infinity : 0))
      let cachedCatalog = yield* makeCatalogCache
      const getConnectionCatalog: typeof cachedCatalog = Effect.suspend(() => {
        const cached = cachedCatalog
        return cached.pipe(
          Effect.exit,
          Effect.flatMap(exit => (cached === cachedCatalog ? exit : getConnectionCatalog)),
        )
      })
      const getLaunchCatalog = getConnectionCatalog.pipe(
        Effect.mapError(
          () =>
            new HarnessConnectionResolutionError({
              code: 'not-found',
              message: 'Harness connection is not available.',
            }),
        ),
      )
      const inspectOnce = (connectionId: string) =>
        Effect.flatMap(getConnectionCatalog, catalog =>
          Effect.flatMap(getDrivers(), drivers =>
            inspectWorkspaceConnection(catalog.connections, drivers, connectionId, {
              resolverOptions: resolverOptions(catalog),
              initializeDeadlineMs: options.connectionInspectionDeadlineMs,
              cleanupDeadlineMs: options.connectionCleanupDeadlineMs,
            }),
          ),
        ).pipe(
          Effect.mapError(error =>
            error instanceof WorkspaceHostError ||
            error instanceof ConnectionInspectionError ||
            error instanceof HarnessConnectionResolutionError
              ? error
              : new WorkspaceHostError({ message: 'Connection inspection failed.' }),
          ),
          untilQuit,
        )
      type CachedInspection = readonly [get: ReturnType<typeof inspectOnce>, invalidate: Effect.Effect<void>]
      // Shared per connection, so a picker reads the warm result instead of spawning the agent again. Failures are
      // never kept, so a retry inspects anew.
      const inspections = new Map<string, CachedInspection>()
      const observedInspections = new Map<string, WorkspaceConnectionInspection>()
      const inspectConnection = (connectionId: string, request: { readonly refresh?: boolean } = {}) =>
        Effect.gen(function* () {
          let cached = inspections.get(connectionId)
          if (!cached) {
            const created = yield* inspectOnce(connectionId).pipe(
              Effect.cachedInvalidateWithTTL(exit => (Exit.isSuccess(exit) ? INSPECTION_TTL : 0)),
            )
            cached = inspections.get(connectionId) ?? created
            inspections.set(connectionId, cached)
          }
          if (request.refresh) {
            observedInspections.delete(connectionId)
            yield* cached[1]
          }
          const result = yield* cached[0]
          if (inspections.get(connectionId) === cached) observedInspections.set(connectionId, result)
          return result
        })
      const discoverPromptCatalogOnce = (connectionId: string, workspacePath: string) =>
        Effect.flatMap(getConnectionCatalog, catalog =>
          Effect.flatMap(getDrivers(), drivers =>
            discoverWorkspacePromptCatalog(catalog.connections, drivers, connectionId, workspacePath, {
              resolverOptions: resolverOptions(catalog),
              initializeDeadlineMs: options.connectionInspectionDeadlineMs,
              cleanupDeadlineMs: options.connectionCleanupDeadlineMs,
            }),
          ),
        ).pipe(
          Effect.mapError(error =>
            error instanceof WorkspaceHostError ||
            error instanceof ConnectionInspectionError ||
            error instanceof HarnessConnectionResolutionError ||
            isAgentDriverFailure(error)
              ? error
              : new WorkspaceHostError({ message: 'Provider prompt catalog could not be loaded.' }),
          ),
          untilQuit,
        )
      // Failures are never kept, so a retry discovers anew.
      const promptCatalogs = yield* Cache.makeWith(
        (key: readonly [connectionId: string, workspacePath: string]) => discoverPromptCatalogOnce(key[0], key[1]),
        {
          capacity: PROMPT_CATALOG_CAPACITY,
          timeToLive: exit => (Exit.isSuccess(exit) ? PROMPT_CATALOG_TTL : 0),
          requireServicesAt: 'lookup',
        },
      )
      const invalidateConnections = Effect.map(makeCatalogCache, replacement => {
        cachedCatalog = replacement
        inspections.clear()
        observedInspections.clear()
      }).pipe(Effect.andThen(Cache.invalidateAll(promptCatalogs)))
      const reInspectConnections = Effect.flatMap(getConnectionCatalog, catalog =>
        Effect.forEach(catalog.rows, row => Effect.ignore(inspectConnection(row.connectionId)), {
          concurrency: 2,
          discard: true,
        }),
      )
      const discoverPromptCatalog = (connectionId: string, workspacePath: string) =>
        Cache.get(promptCatalogs, [connectionId, workspacePath] as const)

      const getDrivers = Effect.fn('WorkspaceHost.getDrivers')(function* () {
        if (driverRegistry) return driverRegistry
        if (!loadingDrivers) {
          loadingDrivers = options.loadDrivers
            ? options
                .loadDrivers()
                .pipe(
                  Effect.mapError(
                    cause => new WorkspaceHostError({ message: 'Harness drivers could not be loaded.', cause }),
                  ),
                )
            : Effect.gen(function* () {
                const { agentDriverRegistryLayer } = yield* Effect.tryPromise({
                  try: () => import('@watchtower/infrastructure/agent-harnesses/drivers/registry'),
                  catch: cause => new WorkspaceHostError({ message: 'Harness drivers could not be loaded.', cause }),
                })
                const context = yield* Layer.buildWithScope(
                  agentDriverRegistryLayer({ runtimeExecutable: options.runtimeExecutable }),
                  appScope,
                )
                return Context.get(context, AgentDriverRegistry)
              })
          loadingDrivers = loadingDrivers.pipe(Effect.tap(value => Effect.sync(() => (driverRegistry = value))))
        }
        const loading = loadingDrivers
        if (!loading) return yield* new WorkspaceHostError({ message: 'Harness drivers could not be loaded.' })
        return yield* loading
      })

      const getExecution = Effect.fn('WorkspaceHost.getExecution')(function* () {
        return yield* executionFor(yield* getSupervisor())
      })

      const executionFor = Effect.fn('WorkspaceHost.executionFor')(function* (context: SupervisorContext) {
        const owner = Context.get(context, WorkspaceWorkerSupervisor)
        const isCurrent = (epoch: number) =>
          !stopped &&
          SubscriptionRef.getUnsafe(owner.status).state === 'ready' &&
          SubscriptionRef.getUnsafe(owner.ownerEpoch) === epoch
        const ownerEpoch = yield* SubscriptionRef.get(owner.ownerEpoch)
        if (ownerEpoch === undefined || !isCurrent(ownerEpoch)) return yield* closedExecution()
        if (execution?.ownerEpoch === ownerEpoch) return execution
        yield* retireExecution().pipe(
          Effect.catch(error => (error.nativeCleanup === 'confirmed' ? Effect.void : Effect.fail(error))),
        )
        yield* adaptStore(owner.store).releaseRetiredDispatches(ownerEpoch)
        const scope = hostScope
        if (!scope) return yield* new WorkspaceHostError({ message: 'Workspace application scope is unavailable.' })
        driverRegistry = yield* getDrivers()
        if (!checkoutResolver) {
          if (options.loadCheckoutResolver)
            checkoutResolver = yield* options
              .loadCheckoutResolver()
              .pipe(
                Effect.mapError(
                  cause => new WorkspaceHostError({ message: 'Checkout validation could not be loaded.', cause }),
                ),
              )
          else {
            const [{ CheckoutResolverLive }, { CommandRunnerLive }, NodeFileSystem, NodePath] =
              yield* Effect.tryPromise({
                try: () =>
                  Promise.all([
                    import('@watchtower/infrastructure/filesystem/checkout-resolver'),
                    import('@watchtower/infrastructure/process/command-runner'),
                    import('@effect/platform-node/NodeFileSystem'),
                    import('@effect/platform-node/NodePath'),
                  ]),
                catch: cause => new WorkspaceHostError({ message: 'Checkout validation could not be loaded.', cause }),
              })
            const checkoutContext = yield* Layer.buildWithScope(
              CheckoutResolverLive.pipe(
                Layer.provide(CommandRunnerLive),
                Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
              ),
              scope,
            )
            checkoutResolver = Context.get(checkoutContext, CheckoutResolver)
          }
        }
        const initialCatalog = yield* getConnectionCatalog
        if (!isCurrent(ownerEpoch)) return yield* closedExecution()
        yield* initialCatalog.resolveContext
        const layers = Layer.mergeAll(
          IdGeneratorLive,
          Layer.succeed(WorkspaceStore, adaptStore(owner.store)),
          Layer.succeed(CheckoutResolver, checkoutResolver),
          Layer.succeed(AgentDriverRegistry, driverRegistry),
          Layer.succeed(
            HarnessConnectionResolver,
            HarnessConnectionResolver.of({
              resolve: (connectionId, driverId) =>
                Effect.gen(function* () {
                  const catalog = yield* getLaunchCatalog
                  const context = yield* catalog.resolveContext
                  return yield* Context.get(context, HarnessConnectionResolver).resolve(connectionId, driverId)
                }),
            }),
          ),
        )
        const serviceScope = yield* Scope.make()
        // The delegation services are built after ExecutionService, so the execution hooks read them lazily.
        const delegationBox: {
          coordinator?: DelegationCoordinator['Service'] | undefined
          delegations?: DelegationService['Service'] | undefined
          chats?: ChatMessageService['Service'] | undefined
          director?: DirectorService['Service'] | undefined
        } = {}
        const composeSession = (
          context: AgentSessionContext,
        ): Effect.Effect<AgentSessionContext, AgentDriverFailure, Scope.Scope> =>
          Effect.gen(function* () {
            const prepared = options.prepareSession ? yield* options.prepareSession(context) : context
            if (context.runId && options.runOrchestration && context.projectId === DIRECTOR_PROJECT_ID) {
              const { director } = delegationBox
              if (!director) return yield* new InvalidDriverStateError({ operation: 'prepareSession' })
              const endpoint = yield* acquireDirectorMcp({
                caller: callerOf(context, context.runId),
                director,
                run: options.runOrchestration,
              })
              const stdio = options.directorStdio?.(endpoint)
              return {
                ...prepared,
                mcpEndpoints: [...(prepared.mcpEndpoints ?? []), stdio ? { ...endpoint, stdio } : endpoint],
              }
            }
            // Coach and Director never delegate or message chats through the orchestrator.
            if (!context.runId || !options.runOrchestration || NO_ORCHESTRATOR.has(context.projectId)) return prepared
            const delegations = delegationBox.delegations
            const chats = delegationBox.chats
            if (!delegations || !chats)
              // Orchestration is not ready yet.
              return yield* new InvalidDriverStateError({ operation: 'prepareSession' })
            const endpoint = yield* acquireOrchestratorMcp({
              caller: callerOf(context, context.runId),
              delegations,
              chats,
              run: options.runOrchestration,
            })
            const stdio = options.orchestratorStdio?.(endpoint)
            return {
              ...prepared,
              mcpEndpoints: [...(prepared.mcpEndpoints ?? []), stdio ? { ...endpoint, stdio } : endpoint],
            }
          })
        const serviceContext = yield* Layer.buildWithScope(
          ExecutionService.layer({
            harnessKindForConnection: (connectionId, driverId) =>
              Effect.map(getLaunchCatalog, catalog => {
                const kind = catalog.rows.find(
                  row => row.connectionId === connectionId && row.driverId === driverId,
                )?.harnessKind
                return isHarnessKind(kind) ? kind : undefined
              }),
            ...(options.trackInstanceSession
              ? {
                  trackConnection: (connectionId, driverId, stop) =>
                    Effect.gen(function* () {
                      const catalog = yield* getLaunchCatalog.pipe(
                        Effect.mapError(
                          // The provider is unavailable.
                          error => new InvalidDriverStateError({ operation: 'connect', cause: error }),
                        ),
                      )
                      const row = catalog.rows.find(
                        candidate => candidate.connectionId === connectionId && candidate.driverId === driverId,
                      )
                      if (row?.instanceId && (row.driver === 'antigravity' || row.driver === 'acp-registry'))
                        yield* options.trackInstanceSession?.(row.instanceId, stop) ?? Effect.void
                    }),
                }
              : {}),
            enrichPrompt: options.enrichPrompt,
            prepareSession: composeSession,
            resolveAttachments: options.resolveAttachments,
            modelContextWindowTokens: (connectionId, modelId) =>
              observedInspections.get(connectionId)?.capabilities.models.items.find(model => model.id === modelId)
                ?.contextWindowTokens,
            ownerEpoch,
            closeDeadlineMs: options.closeDeadlineMs,
            publishCommittedEvent: event =>
              SubscriptionRef.update(eventHighWatermark, value => Math.max(value, event.sequence)).pipe(
                Effect.andThen(
                  Effect.suspend(() =>
                    delegationBox.coordinator ? delegationBox.coordinator.observe(event) : Effect.void,
                  ),
                ),
                // A chat_wait on this Task reads the chat again when one of its events commits.
                Effect.andThen(
                  Effect.suspend(() => (delegationBox.chats ? delegationBox.chats.observe(event) : Effect.void)),
                ),
              ),
            onRunFinished: claim =>
              Effect.suspend(() =>
                delegationBox.coordinator ? delegationBox.coordinator.runFinished(claim) : Effect.void,
              ).pipe(
                Effect.andThen(
                  Effect.suspend(() => (delegationBox.chats ? delegationBox.chats.runFinished(claim) : Effect.void)),
                ),
                // Last, once the Run's store state is final: waits for a Run to stop read the store again.
                Effect.ensuring(SubscriptionRef.update(finishedRuns, count => count + 1)),
              ),
          }),
          serviceScope,
        ).pipe(
          Effect.provide(layers),
          Effect.provide(Context.addOrOmit(Context.empty(), HarnessInstallationGate, installationGate)),
          Effect.provideService(FileSystem.FileSystem, filesystem),
          Effect.provideService(Path.Path, path),
          Effect.onExit(exit => (Exit.isFailure(exit) ? Scope.close(serviceScope, Exit.void) : Effect.void)),
        )
        const service = Context.get(serviceContext, ExecutionService)
        // Models come from the last inspection the picker already ran. Neither delegation nor chat_open probes a
        // connection itself.
        const loadConnections = () =>
          Effect.map(
            Effect.orElseSucceed(getConnectionCatalog, () => ({ rows: [] })),
            catalog =>
              catalog.rows.map(row => ({
                id: row.connectionId,
                label: row.label,
                driverId: row.driverId,
                models: observedInspections.get(row.connectionId)?.capabilities.models.items,
              })),
          )
        const delegationLayer = DelegationService.layer({
          ownerEpoch,
          loadConnections,
          ...(options.createWorktree ? { createWorktree: options.createWorktree } : {}),
        }).pipe(
          // A parent's message to its running Delegated Task travels as a chat message (ADR 0054).
          Layer.provideMerge(ChatMessageService.layer({ ownerEpoch, loadConnections })),
          Layer.provideMerge(DelegationCoordinator.layer),
          Layer.provideMerge(
            DirectorService.layer({
              timeZone: computerTimeZone,
              loadConnections,
              prepareHome: options.directorDirectory
                ? ensureDirectorProject(adaptStore(owner.store), options.directorDirectory).pipe(
                    Effect.as({ projectId: DIRECTOR_PROJECT_ID, checkoutId: DIRECTOR_CHECKOUT_ID }),
                    Effect.provideService(CheckoutResolver, checkoutResolver),
                    Effect.provideService(FileSystem.FileSystem, filesystem),
                  )
                : Effect.fail(new WorkspaceHostError({ message: 'Director has no folder.' })),
            }),
          ),
          Layer.provide(Layer.merge(layers, Layer.succeed(ExecutionService, service))),
        )
        const delegationContext = yield* Layer.buildWithScope(delegationLayer, serviceScope).pipe(
          Effect.onExit(exit => (Exit.isFailure(exit) ? Scope.close(serviceScope, Exit.void) : Effect.void)),
        )
        delegationBox.coordinator = Context.get(delegationContext, DelegationCoordinator)
        delegationBox.delegations = Context.get(delegationContext, DelegationService)
        delegationBox.chats = Context.get(delegationContext, ChatMessageService)
        delegationBox.director = Context.get(delegationContext, DirectorService)
        const coordinator = delegationBox.coordinator
        // Dead entries persist, so the count starts from the store; an unreadable count keeps the last one.
        yield* owner.store.countDeadOutboxEffects().pipe(
          Effect.flatMap(count => SubscriptionRef.set(deadOutboxEntries, count)),
          Effect.catch(() => Effect.void),
        )
        const director = Context.get(delegationContext, DirectorService)
        const runSchedule = makeScheduleRunner(adaptStore(owner.store), {
          'director.check': {
            findStarted: (_action, runId) => director.findScheduledCheck(runId),
            start: (_action, runId) => director.scheduledCheck(runId),
          },
          'automation.run': makeAutomationRunner({ store: adaptStore(owner.store), execution: service }),
        })
        const outbox = yield* makeOutboxDispatcher({
          store: owner.store,
          ownerEpoch,
          handlers: {
            'delegation.wake': effect => coordinator.deliverWake(effect.delegationId, effect.settledAt),
            'followUp.pump': () => service.wakeQueuedFollowUps(),
            'schedule.run': effect => runSchedule(effect.runId),
          },
          onDead: () => SubscriptionRef.update(deadOutboxEntries, count => count + 1),
        }).pipe(Scope.provide(serviceScope))
        outboxDispatcher = outbox
        // Settle children whose Runs ended while the app was closed; their wakes are enqueued as outbox entries.
        yield* coordinator.recover(ownerEpoch).pipe(Effect.catch(() => Effect.void))
        // The startup sweep: entries the last owner left owed, released to this one by acquireOwnerEpoch.
        yield* outbox.wake
        execution = {
          ownerEpoch,
          service,
          delegations: delegationBox.delegations,
          director: delegationBox.director,
          outbox,
          scope: serviceScope,
          leases: new Set(),
          retiring: false,
        }
        if (!isCurrent(ownerEpoch)) {
          yield* retireExecution()
          return yield* closedExecution()
        }
        return execution
      })

      const store = new Proxy({} as WorkspaceStore['Service'], {
        get: (_target, key) => {
          if (typeof key !== 'string' || key === 'then' || key in Object.prototype) return undefined
          return (...args: ReadonlyArray<unknown>) =>
            Effect.suspend(() =>
              getSupervisor().pipe(
                Effect.flatMap(context => {
                  const service = Context.get(context, WorkspaceWorkerSupervisor).store
                  const operation: unknown = Reflect.get(adaptStore(service), key)
                  if (typeof operation !== 'function')
                    return Effect.fail(
                      new WorkspaceStoreError({ code: 'invalid-data', message: 'Unknown workspace operation.' }),
                    )
                  return (
                    operation as (...values: ReadonlyArray<unknown>) => Effect.Effect<unknown, WorkspaceStoreError>
                  )(...args)
                }),
              ),
            )
        },
      })
      /** Set on open: starting an execution owner needs the caller's process spawner. */
      let openExecution: Effect.Effect<void, unknown> = Effect.void
      const scheduler: Scheduler = yield* makeScheduler({
        store,
        ids: yield* Effect.provide(IdGenerator, IdGeneratorLive),
        timeZone: computerTimeZone,
        deliver: Effect.suspend(() => openExecution),
      })
      const ensureOpen: WorkspaceHost['Service']['ensureOpen'] = Effect.gen(function* () {
        const context = yield* getSupervisor()
        const owner = Context.get(context, WorkspaceWorkerSupervisor)
        const ownerEpoch = yield* SubscriptionRef.get(owner.ownerEpoch)
        if (ownerEpoch === undefined || queuedRecoveryEpoch === ownerEpoch) return
        queuedRecoveryEpoch = ownerEpoch
        openExecution = executionGate
          .withPermit(getExecution())
          .pipe(Effect.asVoid, Effect.provide(yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner>()))
        yield* Effect.forkIn(
          Effect.sleep(options.schedulesAfterOpenMs ?? SCHEDULES_AFTER_OPEN_MS).pipe(
            Effect.andThen(
              Effect.suspend(() => {
                schedulesOpen = true
                return scheduler.wake
              }),
            ),
          ),
          appScope,
        )
        yield* Effect.forkIn(
          Effect.gen(function* () {
            let afterPosition = 0
            let hasEligibleQueue = false
            while (!hasEligibleQueue) {
              const page = yield* owner.store.listQueuedFollowUpHeads({ afterPosition, limit: 50 })
              for (const head of page.items) {
                afterPosition = head.position
                if (head.held) continue
                const disposition = queuedHeadDisposition(head.context?.runStatus, head.origin)
                if (disposition === 'promote') {
                  hasEligibleQueue = true
                  break
                }
                if (disposition !== 'wait') yield* owner.store.holdQueuedFollowUps(head.conversationId, ownerEpoch)
              }
              if (hasEligibleQueue || !page.nextAfterPosition) break
            }
            if (!hasEligibleQueue) return
            const currentEpoch = yield* SubscriptionRef.get(owner.ownerEpoch)
            if (stopped || ownerEpoch !== currentEpoch || (yield* SubscriptionRef.get(owner.status)).state !== 'ready')
              return
            yield* executionGate.withPermit(
              Effect.gen(function* () {
                const current = yield* SubscriptionRef.get(owner.ownerEpoch)
                if (stopped || ownerEpoch !== current) return
                const owned = yield* getExecution()
                yield* owned.service.wakeQueuedFollowUps().pipe(Effect.catchCause(() => Effect.void))
              }),
            )
          }).pipe(Effect.catchCause(() => Effect.void)),
          appScope,
        )
      })
      // Admission is serialized; each callback holds an independently interruptible epoch lease.
      const withExecution: WorkspaceHost['Service']['withExecution'] = use =>
        Effect.gen(function* () {
          const fiber = yield* executionGate.withPermit(
            Effect.gen(function* () {
              const owned = yield* getExecution()
              return yield* Effect.uninterruptible(
                Effect.gen(function* () {
                  const admitted = yield* Deferred.make<undefined>()
                  const leaseRef: { current?: Fiber.Fiber<unknown, unknown> } = {}
                  const callback = Effect.gen(function* () {
                    yield* Deferred.await(admitted)
                    if (
                      stopped ||
                      owned.retiring ||
                      execution !== owned ||
                      !supervisor ||
                      SubscriptionRef.getUnsafe(supervisor.status).state !== 'ready' ||
                      SubscriptionRef.getUnsafe(supervisor.ownerEpoch) !== owned.ownerEpoch
                    )
                      return yield* closedExecution()
                    return yield* use(owned.service, owned.ownerEpoch, owned.delegations, owned.director)
                  }).pipe(
                    Effect.ensuring(
                      Effect.suspend(() => {
                        if (leaseRef.current) owned.leases.delete(leaseRef.current)
                        return owned.retiring && owned.leases.size === 0
                          ? Scope.close(owned.scope, Exit.void)
                          : Effect.void
                      }),
                    ),
                  )
                  const fiber = yield* Effect.forkIn(Effect.interruptible(callback), owned.scope, {
                    startImmediately: true,
                  })
                  leaseRef.current = fiber
                  owned.leases.add(fiber)
                  yield* Deferred.succeed(admitted, undefined)
                  return fiber
                }),
              )
            }),
          )
          return yield* Fiber.join(fiber).pipe(
            Effect.onInterrupt(() => Fiber.interrupt(fiber).pipe(Effect.timeoutOption(closeDeadlineMs), Effect.asVoid)),
          )
        })

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          stopped = true
          yield* scheduler.stop
          const stoppedStatus: WorkspaceHostStatus = {
            state: 'stopped',
            ownerEpoch: supervisor ? SubscriptionRef.getUnsafe(supervisor.ownerEpoch) : undefined,
          }
          yield* SubscriptionRef.set(status, stoppedStatus)
          const retired = yield* Effect.exit(executionGate.withPermit(retireExecution()))
          const closed = hostScope ? yield* Effect.exit(Scope.close(hostScope, Exit.void)) : Exit.void
          if (Exit.isFailure(retired)) {
            const cause = Exit.isFailure(closed) ? Cause.combine(retired.cause, closed.cause) : retired.cause
            return yield* Effect.failCause(cause).pipe(Effect.orDie)
          }
          if (Exit.isFailure(closed)) return yield* Effect.failCause(closed.cause)
        }),
      )
      return Context.make(
        WorkspaceHost,
        WorkspaceHost.of({
          store,
          ensureOpen,
          withExecution,
          eventHighWatermark,
          chatActivity,
          finishedRuns,
          deadOutboxEntries,
          status,
        }),
      ).pipe(
        Context.add(
          WorkspaceConnections,
          WorkspaceConnections.of({
            list: getConnectionCatalog.pipe(Effect.map(catalog => catalog.rows)),
            invalidate: invalidateConnections,
            reInspect: reInspectConnections,
            inspect: inspectConnection,
            observedInspections: Effect.sync(() => [...observedInspections.values()]),
            prewarm:
              options.prewarmDelay === undefined
                ? Effect.void
                : reInspectConnections.pipe(
                    Effect.ignore,
                    Effect.delay(options.prewarmDelay),
                    Effect.forkIn(appScope),
                    Effect.asVoid,
                  ),
          }),
        ),
        Context.add(WorkspacePromptCatalogs, WorkspacePromptCatalogs.of({ discover: discoverPromptCatalog })),
      )
    }),
  )
