import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

import {
  enrichForkedPrompt,
  WorkspaceConversationForksLive,
} from '@watchtower/core/application/commands/conversation-forks'
import { WorkspaceCheckoutsLive } from '@watchtower/core/application/commands/workspace-checkouts'
import { WorkspaceProjectSetupLive } from '@watchtower/core/application/commands/workspace-project-setup'
import { WorkspaceProjectsLive } from '@watchtower/core/application/commands/workspace-projects'
import {
  enrichSideChatPrompt,
  WorkspaceSideChatsLive,
} from '@watchtower/core/application/commands/workspace-side-chats'
import {
  type AgentDriverFailure,
  type AgentSessionContext,
  InvalidDriverStateError,
} from '@watchtower/core/ports/agent-driver'
import { CheckoutInspection } from '@watchtower/core/ports/checkout-inspection'
import { HarnessInstallationGate } from '@watchtower/core/ports/harness-maintenance'
import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import { SideChatPersistence } from '@watchtower/core/ports/side-chat-persistence'
import { WorkspaceCheckouts } from '@watchtower/core/ports/workspace-checkouts'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { makeAntigravityLauncher } from '@watchtower/infrastructure/agent-harnesses/antigravity/launcher'
import { loadHarnessConnectionCatalog } from '@watchtower/infrastructure/agent-harnesses/connection-catalog'
import { HarnessSetupActivity } from '@watchtower/infrastructure/agent-harnesses/harness-auth/activity'
import { refreshHarnessPath } from '@watchtower/infrastructure/agent-harnesses/refresh-path'
import { HarnessSnapshot } from '@watchtower/infrastructure/agent-harnesses/snapshot'
import { AppConfig } from '@watchtower/infrastructure/config/app-config'
import { ExternalEditorsLive } from '@watchtower/infrastructure/external-editors/external-editors-live'
import { CheckoutBranchesLive } from '@watchtower/infrastructure/filesystem/checkout-branches'
import { CheckoutResolverLive } from '@watchtower/infrastructure/filesystem/checkout-resolver'
import { ProjectProvisionerLive } from '@watchtower/infrastructure/filesystem/project-provisioner'
import {
  closeOperationalLog,
  initOperationalLog,
  logCodeFor,
  safeLogOperationalEvent,
} from '@watchtower/infrastructure/logging/operational-log'
import { IdGeneratorLive } from '@watchtower/infrastructure/platform/id-generator-live'
import { RpcInstrumentationLive } from '@watchtower/infrastructure/rpc/rpc-instrumentation'
import {
  closeMainResources,
  MAIN_RESOURCE_BUDGETS,
  type MainResourcePhaseReport,
  MainResourcesUnconfirmed,
  settleWithin,
  shutdownPhaseRecord,
  startHarnessSnapshotStop,
} from '@watchtower/infrastructure/runtime/quit-coordinator'
import { TerminalHostLive } from '@watchtower/infrastructure/terminal/terminal-host'
import { CheckoutActionsLive } from '@watchtower/infrastructure/workspace/checkout-actions'
import { WorkspaceDevicesLive } from '@watchtower/infrastructure/workspace/devices'
import { ForgePullRequestAdaptersLive } from '@watchtower/infrastructure/workspace/forges/index'
import { PromptAttachments, PromptAttachmentsLive } from '@watchtower/infrastructure/workspace/prompt-attachments'
import { nativePromptPathSearch } from '@watchtower/infrastructure/workspace/prompt-native-search'
import { WorkspacePullRequestsLive } from '@watchtower/infrastructure/workspace/pull-requests'
import { sideChatPersistenceLayer } from '@watchtower/infrastructure/workspace/side-chat-store'
import { PROMPT_REFERENCE_DIRECTORY } from '@watchtower/shared/prompt-links'
import { withReplyContext } from '@watchtower/shared/reply-links'
import {
  ServerApplicationRpcGroup,
  ServerBeaconRpcGroup,
  ServerPanelRpcGroup,
} from '@watchtower/shared/rpc/application'
import { CheckoutInspectionRpcError } from '@watchtower/shared/rpc/checkout-inspection'
import {
  type HostCapabilityError,
  HostCapabilityRpcGroup,
  type ServerBootstrap,
  ServerHostRpcGroup,
} from '@watchtower/shared/rpc/host'
import { clientProtocolLayer, type RpcMessagePort, serverProtocolLayer } from '@watchtower/shared/rpc/port-protocol'
import { TerminalRpcError } from '@watchtower/shared/rpc/terminal'
import { pullRequestRpcMessages, WorkspacePullRequestRpcError } from '@watchtower/shared/rpc/workspace-pull-requests'
import { LedgerUnavailable } from '@watchtower/shared/schemas/ledger-status'
import type { WorkspaceCheckout } from '@watchtower/shared/schemas/workspace'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as RpcClient from 'effect/rpc/RpcClient'
import * as RpcServer from 'effect/rpc/RpcServer'
import * as Scope from 'effect/Scope'

import { createNativeApplicationCapabilities } from './application/native-capabilities.js'
import { harnessLaunchersLayer } from './harness-launchers.js'
import { HarnessSettingsRefresh } from './harness-settings-refresh.js'
import { harnessSettingsFilePersistence, harnessSettingsStoreLayer } from './harness-settings-store.js'
import { HostCapabilities, hostSecretCipherLayer } from './host/host-capabilities.js'
import { HostUpdateStatus } from './host/host-updates.js'
import { LedgerMcpPrewarmLive } from './ledger-mcp-prewarm.js'
import { ledgerUnavailableCause, LedgerWorker } from './ledger-worker.js'
import { LifecycleEvents, LifecycleRelayLive } from './lifecycle-events.js'
import { capturePromiseRunner, type MainServices, makeMainRuntime } from './main-runtime.js'
import { acquireLedgerMcp, ledgerMcpWithStdio } from './mcp/ledger-endpoint.js'
import { LocalLedgerMcp } from './mcp/local-ledger-mcp.js'
import { createLedgerMcpQueries } from './mcp/query-api.js'
import { acpRegistryHandlers } from './rpc/acp-registry-handlers.js'
import { checkoutActionsHandlers } from './rpc/checkout-actions-handlers.js'
import { checkoutInspectionHandlers } from './rpc/checkout-inspection-handlers.js'
import { checkoutNavigationHandlers } from './rpc/checkout-navigation-handlers.js'
import { conversationForkHandlers } from './rpc/conversation-fork-handlers.js'
import { externalEditorsHandlers } from './rpc/external-editors-handlers.js'
import { analyticsHandlers, configHandlers } from './rpc/handlers.js'
import { harnessAuthHandlers } from './rpc/harness-auth-handlers.js'
import { harnessInstallHandlers } from './rpc/harness-install-handlers.js'
import { harnessMaintenanceHandlers } from './rpc/harness-maintenance-handlers.js'
import { harnessSettingsHandlers } from './rpc/harness-settings-handlers.js'
import { hostHandlers } from './rpc/host-handlers.js'
import { ledgerHandlers } from './rpc/ledger-handlers.js'
import { lifecycleHandlers, LifecycleHub, lifecycleLayer } from './rpc/lifecycle.js'
import { nativeHandlers } from './rpc/native-handlers.js'
import { sourceControlHandlers } from './rpc/source-control-handlers.js'
import { terminalHandlers } from './rpc/terminal-handlers.js'
import { lifecycleEventFromWorker } from './rpc/worker-events.js'
import { workspaceDelegationHandlers } from './rpc/workspace-delegation-handlers.js'
import { workspaceDeviceHandlers } from './rpc/workspace-device-handlers.js'
import { workspaceHandlers } from './rpc/workspace-handlers.js'
import { workspacePullRequestHandlers } from './rpc/workspace-pull-request-handlers.js'
import { workspaceSideChatHandlers } from './rpc/workspace-side-chat-handlers.js'
import { ShutdownGate } from './shutdown-gate.js'
import {
  sourceControlSettingsFilePersistence,
  sourceControlSettingsStoreLayer,
} from './source-control-settings-store.js'
import { serveEndpoint } from './transport/endpoint.js'
import type { ServerConnectionRole } from './transport/tokens.js'
import { checkoutInspectionWorkerLayer } from './workers/checkout/client.js'
import { DbWorkerClient } from './workers/client.js'
import { DbWorkerLive, type DbWorkerRpc } from './workers/db-worker.js'
import { withChatReferences } from './workspace/chat-references.js'
import { resolveCheckoutPath } from './workspace/checkout-paths.js'
import { COACH_PROJECT_ID, ensureCoachProject } from './workspace/coach-project.js'
import { watchHarnessSettings } from './workspace/harness-refresh.js'
import { WorkspaceConnections, WorkspaceHost, WorkspaceHostLive } from './workspace/host.js'
import { withoutManagedProjectGit, withoutManagedRootGit } from './workspace/managed-roots.js'
import { createPromptReferenceFiles } from './workspace/prompt-references.js'
import {
  resolveGitCheckoutPath,
  resolveRegisteredCheckout,
  resolveRegisteredCheckoutPath,
  resolveWorkspaceTerminalTaskCwd,
} from './workspace/registered-checkouts.js'
import { ensureScratchProject } from './workspace/scratch-project.js'
import { WorktreeCheckouts } from './workspace/worktree-checkouts.js'

/**
 * The Watchtower server (ADR 0060): the usage ledger and its db-worker, the Workspace engine and its workers, the
 * harnesses and the local MCP endpoints, behind one authenticated loopback endpoint. It needs no Electron: the desktop
 * shell launches it as a child process and attaches as its host, offering the native capabilities (secret store,
 * dialogs, the Workspace browser) over a second connection. A server without a shell runs with those unavailable.
 */
export interface ServerOptions {
  readonly bootstrap: ServerBootstrap
  /** 0 picks a free port. */
  readonly port: number
  /** A desktop shell will attach: capability calls wait for it instead of failing at once. */
  readonly expectHost: boolean
  /** The endpoint listens; the bound port. */
  readonly onListening: (port: number) => void
  /** A boot failure the server cannot recover from; it shuts down after reporting it. */
  readonly onFatal: (message: string) => void
}

export interface RunningServer {
  /** Graceful shutdown: refuses new work, drains connections, closes the workers and the runtime. Idempotent. */
  readonly shutdown: () => Promise<void>
  /** Settles once the shutdown finished. */
  readonly closed: Promise<void>
}

/** Window connections get this long to unwind before the data plane closes under them. */
const CONNECTION_DRAIN_MS = 1_500
/** The native file search runs indexer and watcher threads; the process must not exit while they run. */
const NATIVE_SEARCH_DISPOSE_MS = 3_000
/** The harness snapshot stops from the start of the shutdown until the producers phase would end at the latest. */
const HARNESS_SNAPSHOT_STOP_MS = CONNECTION_DRAIN_MS + NATIVE_SEARCH_DISPOSE_MS + MAIN_RESOURCE_BUDGETS.producersMs

function logShutdownPhases(phases: ReadonlyArray<MainResourcePhaseReport>): void {
  for (const report of phases) {
    const record = shutdownPhaseRecord(report, error => logCodeFor(error))
    safeLogOperationalEvent(record.level, 'app.shutdown.phase', record.fields)
  }
}

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const { bootstrap } = options
  const dataDir = bootstrap.dataDir
  try {
    // Stdout carries the launcher's JSON lines; the development echo goes to stderr.
    await initOperationalLog({ logDir: join(dataDir, 'logs'), isPackaged: bootstrap.isPackaged, echoTo: 'stderr' })
  } catch {
    /* logging must never break boot */
  }

  const hostCapabilities = HostCapabilities.make({ expectHost: options.expectHost })
  const hostCapabilitiesLayer = Layer.succeed(HostCapabilities, hostCapabilities)
  const secretCipherLayer = hostSecretCipherLayer.pipe(Layer.provide(hostCapabilitiesLayer))
  const hostUpdateStatusLayer = HostUpdateStatus.layer(bootstrap.appVersion)

  const rendererLifecycleLayer = lifecycleLayer<HostUpdateStatus | HarnessSnapshot | LedgerWorker>({
    epoch: randomUUID(),
    readSnapshot: {
      scanStatus: () => readWorkerSnapshot(worker => worker['store:status'](), { scanned: false }),
      scanActivity: () =>
        readWorkerSnapshot(worker => worker['scan:active'](), false).pipe(
          Effect.map(scanning => ({ scanning, progress: null, error: null })),
        ),
      currency: () => readWorkerSnapshot(worker => worker['currency:get'](), { code: 'USD', symbol: '$', rate: 1 }),
      updater: () => Effect.flatMap(HostUpdateStatus, updates => updates.current),
      harnesses: () => Effect.flatMap(HarnessSnapshot, snapshot => snapshot.current()),
    },
  }).pipe(Layer.provideMerge(hostUpdateStatusLayer))

  const sideChatStorageLayer = sideChatPersistenceLayer(join(dataDir, 'workspace', 'side-chats'))

  const workspaceCheckoutInspectionHandlers = Layer.unwrap(
    Effect.gen(function* () {
      const host = yield* WorkspaceHost
      const inspection = yield* CheckoutInspection
      return checkoutInspectionHandlers({
        resolveCheckoutPath: request =>
          resolveRegisteredCheckout(request).pipe(
            Effect.mapError(code =>
              code === 'not-found'
                ? new CheckoutInspectionRpcError({ code, message: 'Checkout record was not found.' })
                : new CheckoutInspectionRpcError({ code, message: 'Checkout inspection is unavailable.' }),
            ),
          ),
      }).pipe(Layer.provide(Layer.succeed(CheckoutInspection, withoutManagedRootGit(host.store, inspection))))
    }),
  )

  /** Promise-shaped native adapters run a host capability; it needs no service, so the default runtime runs it. */
  const runHost = <A>(effect: Effect.Effect<A, HostCapabilityError>): Promise<A> => Effect.runPromise(effect)

  /** The agent's browser is the shell's: it serves the endpoint for the Agent Session and keeps the stdio bridge
   *  for harnesses that accept only stdio servers. Without a shell the session starts without a browser. */
  const browserEndpoint = (context: AgentSessionContext): Effect.Effect<AgentSessionContext, never, Scope.Scope> =>
    hostCapabilities
      .browserSession({
        sessionId: context.sessionId,
        projectId: context.projectId,
        taskId: context.taskId,
        conversationId: context.conversationId,
        checkoutId: context.checkoutId,
        workspacePath: context.workspacePath,
        generation: context.generation,
      })
      .pipe(
        Effect.map(endpoint => ({
          ...context,
          mcpEndpoints: [
            {
              name: 'watchtower-browser' as const,
              ...endpoint,
              stdio: {
                command: process.execPath,
                args: [join(__dirname, 'browser-mcp-proxy.js')],
                env: [
                  { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
                  { name: 'WATCHTOWER_BROWSER_MCP_URL', value: endpoint.url },
                  { name: 'WATCHTOWER_BROWSER_MCP_TOKEN', value: endpoint.token },
                ],
              },
            },
          ],
        })),
        Effect.catchTag('HostCapabilityError', error => {
          safeLogOperationalEvent('warn', 'workspace.browser.unavailable', { code: error.code })
          return Effect.succeed(context)
        }),
      )

  // Only the inert host is acquired at boot. Its worker, database and drivers stay lazy.
  const workspaceHostLayer = Layer.effectContext(
    Effect.gen(function* () {
      const snapshot = yield* HarnessSnapshot
      const ledger = yield* LedgerWorker
      const sideChatStorage = yield* SideChatPersistence
      const chatReferenceFiles = createPromptReferenceFiles(join(dataDir, 'workspace', PROMPT_REFERENCE_DIRECTORY))
      const installationGate = yield* HarnessInstallationGate
      const setupActivity = yield* HarnessSetupActivity
      const lifecycle = yield* LifecycleEvents
      const worktrees = yield* WorktreeCheckouts
      const attachments = yield* PromptAttachments
      // Promise-only APIs (the MCP request handlers) run on the captured services, never on the runtime itself.
      const runPromise = yield* capturePromiseRunner
      const scope = yield* Effect.acquireRelease(Scope.make(), scope =>
        Scope.close(scope, Exit.void).pipe(
          Effect.onExit(exit =>
            Effect.sync(() => {
              const confirmed = Exit.isSuccess(exit)
              safeLogOperationalEvent(confirmed ? 'info' : 'error', 'workspace.close', {
                outcome: confirmed ? 'success' : 'failed',
                code: confirmed ? 'cleanup-confirmed' : 'cleanup-unconfirmed',
              })
            }),
          ),
        ),
      )
      const context = yield* Layer.buildWithScope(
        WorkspaceHostLive({
          prepareSession: (context): Effect.Effect<AgentSessionContext, AgentDriverFailure, Scope.Scope> => {
            // Coaching reads the usage ledger and nothing else: no browser, and the host adds no orchestrator.
            if (context.projectId === COACH_PROJECT_ID)
              return Effect.flatMap(ledger.current, worker =>
                Option.isNone(worker)
                  ? // The ledger worker is not ready yet.
                    Effect.fail(new InvalidDriverStateError({ operation: 'prepareSession' }))
                  : acquireLedgerMcp(createLedgerMcpQueries(worker.value), runPromise).pipe(
                      Effect.map(endpoint => ({
                        ...context,
                        mcpEndpoints: [
                          ...(context.mcpEndpoints ?? []),
                          ledgerMcpWithStdio(endpoint, process.execPath, join(__dirname, 'ledger-mcp-proxy.js')),
                        ],
                      })),
                    ),
              )
            return browserEndpoint(context)
          },
          orchestratorStdio: endpoint => ({
            command: process.execPath,
            args: [join(__dirname, 'orchestrator-mcp-proxy.js')],
            env: [
              { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
              { name: 'WATCHTOWER_ORCHESTRATOR_MCP_URL', value: endpoint.url },
              { name: 'WATCHTOWER_ORCHESTRATOR_MCP_TOKEN', value: endpoint.token },
            ],
          }),
          runOrchestration: runPromise,
          // WorkspaceCheckouts is composed on the host's store, so it is read through a handle bound after the graph.
          createWorktree: (request): Effect.Effect<WorkspaceCheckout, unknown> => worktrees.createWorktree(request),
          enrichPrompt: (claim, store) =>
            enrichSideChatPrompt(claim.taskId, claim.prompt, claim.nativeSessionId).pipe(
              Effect.provideService(SideChatPersistence, sideChatStorage),
              Effect.provideService(WorkspaceStore, store),
              // A forked chat's fresh Agent Session starts from the source history through the fork point (ADR 0056).
              Effect.flatMap(prompt => enrichForkedPrompt(store, claim.conversationId, prompt, claim.nativeSessionId)),
              // The side chat or fork context could not be read.
              Effect.mapError(error => new InvalidDriverStateError({ operation: 'submit', cause: error })),
              // Cited chats are named for the agent to read; an unreadable chat is marked unavailable, never fatal.
              Effect.flatMap(prompt => withChatReferences(prompt, store, chatReferenceFiles)),
              // A reply names the response it answers; the response itself stays in the history.
              Effect.map(prompt => withReplyContext(prompt, claim.conversationId)),
            ),
          resolveAttachments: references =>
            attachments.resolve(references).pipe(
              // A saved attachment is missing or failed integrity validation.
              Effect.mapError(error => new InvalidDriverStateError({ operation: 'submit', cause: error })),
            ),
          filename: join(dataDir, 'workspace.db'),
          prewarmConnections: true,
          workerPath: join(__dirname, 'workspace-worker.js'),
          runtimeExecutable: process.execPath,
          // Leave headroom inside the shell's quit ceiling for the worker and ledger drain.
          closeDeadlineMs: 3_000,
          closeTimeoutMs: 2_000,
          loadConnectionCatalog: () => loadHarnessConnectionCatalog(snapshot, process.execPath),
          // Sign-in, sign-out and runtime removal stop and wait for these sessions; a provider being set up refuses new ones.
          trackInstanceSession: (instanceId, driver, stop) =>
            setupActivity
              .trackSession(instanceId, driver, stop)
              .pipe(Effect.mapError(error => new InvalidDriverStateError({ operation: 'connect', cause: error }))),
        }),
        scope,
      ).pipe(Effect.provideService(HarnessInstallationGate, installationGate))
      const connections = Context.get(context, WorkspaceConnections)
      const settings = yield* HarnessSettingsStore
      const refreshHarnessSettings = yield* watchHarnessSettings({
        settings,
        snapshot,
        invalidateConnections: connections.invalidate,
        reInspectConnections: connections.reInspect,
        refreshPath: refreshHarnessPath(),
        publish: rows => lifecycle.publishUnsafe({ _tag: 'HarnessesChanged', rows }),
      })
      const services = yield* Effect.context<MainServices>()
      const refresh = refreshHarnessSettings.pipe(Effect.provide(Context.omit(Scope.Scope)(services)))
      // Harness Maintenance runs this refresh after an update; the Harness Settings handlers read it there too.
      yield* (yield* HarnessSettingsRefresh).install(refresh)
      return context
    }),
  ).pipe(Layer.provide(sideChatStorageLayer))
  const workspaceStoreLayer = Layer.effect(
    WorkspaceStore,
    Effect.map(WorkspaceHost, host => host.store),
  )
  const workspaceCheckoutsLayer = Layer.effect(
    WorkspaceCheckouts,
    Effect.map(WorkspaceCheckouts, withoutManagedProjectGit),
  ).pipe(Layer.provide(WorkspaceCheckoutsLive(join(dataDir, 'worktrees'))))
  const workspaceLayer = Layer.merge(WorkspaceProjectSetupLive, WorktreeCheckouts.bindLive).pipe(
    Layer.provideMerge(WorkspaceProjectsLive),
    Layer.provideMerge(WorkspaceSideChatsLive.pipe(Layer.provide(sideChatStorageLayer))),
    Layer.provideMerge(WorkspaceConversationForksLive),
    Layer.provideMerge(workspaceCheckoutsLayer),
    Layer.provideMerge(
      Layer.mergeAll(
        CheckoutResolverLive,
        CheckoutBranchesLive,
        checkoutInspectionWorkerLayer(join(__dirname, 'checkout-worker.js')),
        CheckoutActionsLive,
        ExternalEditorsLive,
        WorkspaceDevicesLive,
        WorkspacePullRequestsLive.pipe(
          Layer.provide(ForgePullRequestAdaptersLive.pipe(Layer.provide(FetchHttpClient.layer))),
        ),
        ProjectProvisionerLive,
        IdGeneratorLive,
        workspaceStoreLayer,
      ),
    ),
    Layer.provideMerge(workspaceHostLayer),
    Layer.provideMerge(
      sourceControlSettingsStoreLayer({
        persistence: sourceControlSettingsFilePersistence(join(dataDir, 'source-control-settings.json')),
      }).pipe(Layer.provide(secretCipherLayer)),
    ),
    Layer.provideMerge(WorktreeCheckouts.layer),
    Layer.provideMerge(PromptAttachmentsLive(join(dataDir, 'workspace', 'attachments'))),
  )

  /** The application window's handlers. They hold no per-connection state, so they are built once (AppRpcHandlers). */
  const appHandlers = Layer.mergeAll(
    workspaceHandlers<Effect.Services<ReturnType<typeof ensureScratchProject | typeof ensureCoachProject>>>({
      promptReferences: createPromptReferenceFiles(join(dataDir, 'workspace', PROMPT_REFERENCE_DIRECTORY)),
      chooseProjectDirectory: () => hostCapabilities.openDialog({ title: 'Open a Project', target: 'directory' }),
      prepareScratchProject: store => ensureScratchProject(store, join(dataDir, 'workspace', 'scratch')),
      prepareCoachProject: store => ensureCoachProject(store, join(dataDir, 'workspace', 'coach')),
    }),
    Layer.unwrap(
      Effect.map(WorkspaceHost, host =>
        terminalHandlers({
          resolveTaskCwd: (taskId, checkoutId) =>
            resolveWorkspaceTerminalTaskCwd(taskId, checkoutId).pipe(
              Effect.provideService(WorkspaceHost, host),
              Effect.mapError(error =>
                error instanceof TerminalRpcError
                  ? error
                  : new TerminalRpcError({
                      code: 'cwd-unavailable',
                      message: 'The Task checkout is unavailable.',
                    }),
              ),
            ),
          resolveDraftCwd: target =>
            Effect.gen(function* () {
              yield* host.ensureOpen
              if (target.projectId) {
                return yield* resolveCheckoutPath({
                  projectId: target.projectId,
                  ...(target.checkoutId ? { checkoutId: target.checkoutId } : {}),
                })
              }
              const scratch = yield* ensureScratchProject(host.store, join(dataDir, 'workspace', 'scratch'))
              return scratch.mainCheckout.path
            }).pipe(
              Effect.provideService(WorkspaceHost, host),
              Effect.mapError(
                () =>
                  new TerminalRpcError({
                    code: 'cwd-unavailable',
                    message: 'The Task checkout is unavailable.',
                  }),
              ),
            ),
        }),
      ),
    ),
    workspaceCheckoutInspectionHandlers,
    checkoutActionsHandlers({ resolveCheckoutPath: resolveGitCheckoutPath }),
    checkoutNavigationHandlers({
      resolveCheckoutPath: resolveRegisteredCheckoutPath,
      native: {
        openPath: path => runHost(hostCapabilities.openPath(path)),
        openExternal: url => runHost(hostCapabilities.openExternal(url)),
        reveal: path => runHost(hostCapabilities.reveal(path)),
        chooseSavePath: name =>
          runHost(
            hostCapabilities.saveDialog({ title: 'Save file copy', defaultPath: join(bootstrap.downloadsDir, name) }),
          ),
      },
    }),
    externalEditorsHandlers,
    workspaceDeviceHandlers({ chooseInstallPath: request => hostCapabilities.openDialog(request) }),
    // CommandRunner and the Node platform come from the main graph, so its overrides apply here too.
    sourceControlHandlers,
    workspacePullRequestHandlers({
      resolveCheckoutPath: scope =>
        resolveGitCheckoutPath(scope).pipe(
          Effect.mapError(
            () =>
              new WorkspacePullRequestRpcError({
                code: 'not-found',
                message: pullRequestRpcMessages['not-found'],
              }),
          ),
        ),
    }),
    workspaceSideChatHandlers,
    conversationForkHandlers,
    workspaceDelegationHandlers,
    Layer.unwrap(
      Effect.map(
        Effect.flatMap(HarnessSettingsRefresh, installed => installed.current),
        refresh => harnessSettingsHandlers(Option.isSome(refresh) ? { refresh: refresh.value } : {}),
      ),
    ),
    harnessMaintenanceHandlers(),
    acpRegistryHandlers(),
    harnessInstallHandlers(),
    harnessAuthHandlers(),
    ledgerHandlers({ revealFile: filename => hostCapabilities.reveal(filename) }),
  )

  /**
   * The application handlers, built once on the first application connection in the scope of the runtime and shared
   * by every later one (a reload, a second window). Only the role handlers are built per connection.
   */
  class AppRpcHandlers extends Context.Service<
    AppRpcHandlers,
    { readonly context: Effect.Effect<Context.Context<Layer.Success<typeof appHandlers>>> }
  >()('watchtower/server/AppRpcHandlers') {}

  const appRpcHandlersLayer = Layer.effect(
    AppRpcHandlers,
    Effect.gen(function* () {
      const scope = yield* Effect.scope
      const services = yield* Effect.context<Layer.Services<typeof appHandlers>>()
      const context = yield* Effect.cached(
        Effect.uninterruptible(Layer.buildWithScope(appHandlers, scope)).pipe(Effect.provide(services)),
      )
      return AppRpcHandlers.of({ context })
    }),
  )

  const ledgerWorkerLayer = LedgerWorker.layer({
    filename: join(dataDir, 'ledger.db'),
    spawn: Effect.gen(function* () {
      const config = yield* AppConfig
      const lifecycle = yield* LifecycleEvents
      const db = yield* DbWorkerClient.make(
        { dbPath: join(dataDir, 'ledger.db'), dataDir, cacheDir: config.paths.cacheDir, appPaths: config.paths },
        join(__dirname, 'db-worker.js'),
      )
      relayWorkerEvents(db, lifecycle)
      return db
    }),
  })

  const mainRuntime = makeMainRuntime(
    {
      clientVersion: bootstrap.appVersion,
      appPath: bootstrap.appPath,
      cacheDir: join(dataDir, 'cache'),
      harnessSettings: Layer.unwrap(
        Effect.map(LifecycleEvents, lifecycle =>
          harnessSettingsStoreLayer({
            persistence: harnessSettingsFilePersistence(join(dataDir, 'harness-settings.json')),
            onChange: settings => lifecycle.publishUnsafe({ _tag: 'HarnessSettingsChanged', settings }),
          }),
        ),
      ).pipe(Layer.provide(secretCipherLayer)),
      acpRegistryUserDataDir: dataDir,
      harnessUserDataDir: dataDir,
      harnessLaunchers: harnessLaunchersLayer({
        antigravity: makeAntigravityLauncher({ userData: dataDir }),
      }),
    },
    {},
    appRpcHandlersLayer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          workspaceLayer,
          // The hub subscribes to the lifecycle topic as the graph builds; events published earlier are replayed to it.
          LifecycleRelayLive.pipe(Layer.provideMerge(rendererLifecycleLayer)),
          TerminalHostLive,
          // The launch prewarms the ledger MCP endpoint below; this prewarms it again after a rebuild.
          LedgerMcpPrewarmLive,
          hostCapabilitiesLayer,
        ),
      ),
      Layer.provideMerge(ledgerWorkerLayer),
    ),
  )

  /** A damaged or rebuilding ledger reads as `whileUnavailable`: the window snapshots and shows the ledger's own state. */
  function readWorkerSnapshot<A>(
    read: (worker: DbWorkerRpc) => Effect.Effect<A, unknown>,
    whileUnavailable: A,
  ): Effect.Effect<A, Error, LedgerWorker> {
    return Effect.flatMap(LedgerWorker, ledger => ledger.current).pipe(
      Effect.flatMap(worker => (Option.isSome(worker) ? read(worker.value.rpc) : Effect.fail(undefined))),
      Effect.catchIf(
        error => ledgerUnavailableCause(error) !== undefined,
        () => Effect.succeed(whileUnavailable),
      ),
      Effect.mapError(() => new Error('Data worker unavailable')),
    )
  }

  /** The lifecycle hub projects worker events to each authenticated window role. */
  function relayWorkerEvents(db: DbWorkerClient, topic: LifecycleEvents['Service']): void {
    db.onReplaced(() => topic.publishUnsafe({ _tag: 'WorkerReplaced' }))
    db.onEvent(event => {
      const lifecycle = lifecycleEventFromWorker(event)
      if (lifecycle._tag === 'Failure') {
        safeLogOperationalEvent('warn', 'rpc.worker-event.invalid', {
          op: lifecycle.failure.event,
          code: lifecycle.failure.code,
        })
      } else if (lifecycle.success) topic.publishUnsafe(lifecycle.success)
      if (event.event === 'oplog') safeLogOperationalEvent(event.level, event.logEvent, event.fields, 'worker')
    })
  }

  // The data plane boots first: the worker owns the ledger from here on — requests queue on its port until its
  // synchronous init finishes.
  const ledger = await mainRuntime.runPromise(LedgerWorker)
  const db = await mainRuntime.runPromise(ledger.start)
  const appRpc = await mainRuntime.runPromise(AppRpcHandlers)
  const dbWorker = DbWorkerLive(db.rpc)
  const ledgerQueries = createLedgerMcpQueries(db)
  const runOnMain = <A, E>(effect: Effect.Effect<A, E, MainServices>): Promise<A> => mainRuntime.runPromise(effect)
  const nativeCapabilities = createNativeApplicationCapabilities({
    workerReady: ledger.awaitReady,
    ledgerQueries,
    requestCsvFolder: outputPath => db.call({ tag: 'export:csv', payload: { outputPath } }),
    version: bootstrap.appVersion,
    skillDirectory: join(homedir(), '.agents', 'skills'),
    exportDirectory: () => bootstrap.documentsDir,
    showSaveDialog: request => runOnMain(hostCapabilities.saveDialog(request)),
  })
  // The application's handlers are built once (AppRpcHandlers). These are built per connection with the role's.
  const sharedHandlers = Layer.mergeAll(
    configHandlers(
      Effect.flatMap(LifecycleHub, hub => hub.currentConfigRevision),
      Effect.flatMap(LifecycleHub, hub => hub.currentLedgerGeneration),
    ),
    lifecycleHandlers,
    nativeHandlers(nativeCapabilities),
  )

  let shutdownRequested: () => void = () => undefined
  const shutdownSignal = new Promise<void>(resolve => {
    shutdownRequested = resolve
  })

  /** Serves one authenticated connection until its port closes. */
  const serveConnection = (port: RpcMessagePort, role: ServerConnectionRole) =>
    Effect.scoped(
      Effect.gen(function* () {
        const closed = yield* Deferred.make<undefined>()
        yield* Effect.acquireRelease(
          port.subscribeClose(() => Deferred.doneUnsafe(closed, Exit.succeed(undefined))),
          unsubscribe => Effect.sync(unsubscribe),
        )
        const handlers = Layer.mergeAll(analyticsHandlers(role === 'panel' ? 'panel' : 'app'), sharedHandlers).pipe(
          Layer.provide(dbWorker),
        )
        // RpcInstrumentation opens each request's span with its group and method, so the server's own span, which
        // would add a second record per request and only knows the method, stays off.
        const rpcOptions = { disableTracing: true, disableFatalDefects: true } as const
        const provideHandlers = Effect.provide(
          Layer.mergeAll(handlers, serverProtocolLayer(port), RpcInstrumentationLive),
        )
        const program = (() => {
          switch (role) {
            case 'app':
              return Effect.flatMap(appRpc.context, shared =>
                RpcServer.make(ServerApplicationRpcGroup, rpcOptions).pipe(Effect.provide(shared)),
              ).pipe(provideHandlers)
            case 'panel':
              return RpcServer.make(ServerPanelRpcGroup, rpcOptions).pipe(provideHandlers)
            case 'beacon':
              return RpcServer.make(ServerBeaconRpcGroup, rpcOptions).pipe(provideHandlers)
            case 'host':
              return RpcServer.make(ServerHostRpcGroup, rpcOptions).pipe(
                Effect.provide(hostHandlers({ shutdown: Effect.sync(() => shutdownRequested()) })),
                provideHandlers,
              )
          }
        })()
        yield* Effect.raceFirst(program, Deferred.await(closed))
      }),
    )

  /** Holds the shell's capability connection: the server is its RPC client until the port closes. */
  const attachHost = (port: RpcMessagePort) =>
    Effect.scoped(
      Effect.gen(function* () {
        const closed = yield* Deferred.make<undefined>()
        yield* Effect.acquireRelease(
          port.subscribeClose(() => Deferred.doneUnsafe(closed, Exit.succeed(undefined))),
          unsubscribe => Effect.sync(unsubscribe),
        )
        // The protocol lives in this connection's scope: providing it to `make` alone would close the port right after.
        const protocol = yield* Layer.build(clientProtocolLayer(port))
        const client = yield* RpcClient.make(HostCapabilityRpcGroup).pipe(Effect.provideContext(protocol))
        yield* hostCapabilities.attach(client)
        safeLogOperationalEvent('info', 'server.host.attached', {})
        yield* Deferred.await(closed)
        safeLogOperationalEvent('info', 'server.host.detached', {})
      }),
    )

  let listened: (port: number) => void = () => undefined
  let listenFailed: (error: Error) => void = () => undefined
  const listening = new Promise<number>((resolve, reject) => {
    listened = resolve
    listenFailed = reject
  })
  const endpoint = mainRuntime.runFork(
    Effect.scoped(
      Effect.gen(function* () {
        const port = yield* serveEndpoint({
          tokens: bootstrap.tokens,
          port: options.port,
          serve: serveConnection,
          attachHost,
        })
        yield* Effect.sync(() => listened(port))
        return yield* Effect.never
      }),
    ).pipe(Effect.tapCause(cause => Effect.sync(() => listenFailed(new Error(String(cause)))))),
  )
  const port = await listening
  safeLogOperationalEvent('info', 'server.listening', {})
  options.onListening(port)

  /** The delayed harness-snapshot detection fiber: interrupted on shutdown. */
  const harnessSnapshotStartup = mainRuntime.runFork(
    Effect.flatMap(HarnessSnapshot, snapshot =>
      Effect.sleep(Duration.millis(1500)).pipe(
        Effect.andThen(snapshot.start()),
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => snapshot.shutdown()),
      ),
    ).pipe(Effect.catchCause(() => Effect.void)),
  )

  // Prewarm the local MCP endpoint after the data worker is ready when requested.
  const ledgerReady = mainRuntime.runPromise(ledger.awaitReady)
  void ledgerReady
    .then(async () => {
      safeLogOperationalEvent('info', 'boot.ready', {})
      safeLogOperationalEvent('info', 'worker.ready', {}, 'worker')
      const startupMode = await db.call({ tag: 'ledger-mcp:startup:get', payload: undefined })
      if (startupMode === 'at-launch') {
        await mainRuntime.runPromise(Effect.flatMap(LocalLedgerMcp, local => local.connection(ledgerQueries)))
      }
    })
    .catch(err => {
      if (err instanceof LedgerUnavailable) return
      safeLogOperationalEvent('error', 'boot.error', {
        code: logCodeFor(err, 'prewarm-failed'),
      })
    })

  // A damaged ledger file does not stop the server: LedgerWorker logs it once, Workspace runs as usual and the ledger
  // screens offer the rebuild. Any other boot failure cannot heal — report it once and shut down instead of serving
  // errors forever. The worker is never respawned in that case (client policy).
  void ledgerReady.then(undefined, err => {
    if (err instanceof LedgerUnavailable) return
    safeLogOperationalEvent('error', 'boot.error', { code: logCodeFor(err, 'boot-failed') })
    safeLogOperationalEvent('error', 'worker.error', { op: 'worker', code: logCodeFor(err, 'boot-failed') }, 'worker')
    options.onFatal(err instanceof Error ? err.message : String(err))
    shutdownRequested()
  })

  /** Waits for one step of the shutdown up to its budget and records how it went beside the resource phases. */
  const timedPhase = async (op: string, work: Promise<unknown>, deadlineMs: number): Promise<void> => {
    const started = performance.now()
    let settled = false
    await settleWithin(
      work.then(
        () => (settled = true),
        () => (settled = true),
      ),
      deadlineMs,
    )
    safeLogOperationalEvent(settled ? 'debug' : 'warn', 'app.shutdown.phase', {
      op,
      durationMs: Math.round(performance.now() - started),
      outcome: settled ? 'success' : 'failed',
      ...(settled ? {} : { code: 'deadline' }),
    })
  }

  let shutdownPromise: Promise<void> | undefined
  const shutdown = (): Promise<void> => {
    shutdownPromise ??= (async () => {
      // From here on no agent or CLI process starts: guarded work in flight (connection inspections, probes) is
      // interrupted and new spawns are refused, so nothing started after the shutdown began counts against its budgets.
      await mainRuntime.runPromise(Effect.flatMap(ShutdownGate, gate => gate.begin)).catch(() => {})
      // The endpoint closes next and the shell with it: nothing may wait for it to attach again.
      await mainRuntime.runPromise(hostCapabilities.close).catch(() => {})
      const harnessSnapshot = startHarnessSnapshotStop(
        () => mainRuntime.runPromise(Fiber.interrupt(harnessSnapshotStartup)),
        HARNESS_SNAPSHOT_STOP_MS,
      )
      // Closing the endpoint ends every connection, the shell's capability connection included.
      await timedPhase('connections', mainRuntime.runPromise(Fiber.interrupt(endpoint)), CONNECTION_DRAIN_MS)
      await timedPhase('prompt-path-search', nativePromptPathSearch.dispose(), NATIVE_SEARCH_DISPOSE_MS)
      try {
        const phases = await closeMainResources({
          stopLedgerMcp: () => mainRuntime.runPromise(Effect.flatMap(LocalLedgerMcp, local => local.shutdown())),
          harnessSnapshot,
          stopWorker: () => mainRuntime.runPromise(Effect.flatMap(LedgerWorker, ledger => ledger.shutdown)),
          disposeRuntime: () => mainRuntime.dispose(),
        })
        logShutdownPhases(phases)
      } catch (error) {
        const unconfirmed = error instanceof MainResourcesUnconfirmed ? error.unconfirmed : []
        if (error instanceof MainResourcesUnconfirmed) logShutdownPhases(error.phases)
        safeLogOperationalEvent('error', 'app.shutdown', {
          outcome: 'failed',
          code: logCodeFor(error, 'resources-unconfirmed'),
          // Which phases did not confirm and the longest of their waits; each one's own record precedes this one.
          label: unconfirmed.map(report => report.phase).join(','),
          count: unconfirmed.length,
          durationMs: Math.max(0, ...unconfirmed.map(report => report.durationMs)),
        })
        throw error
      } finally {
        try {
          closeOperationalLog()
        } catch {
          /* best effort */
        }
      }
    })()
    return shutdownPromise
  }
  void shutdownSignal.then(() => shutdown().catch(() => undefined))
  const closed = shutdownSignal.then(() => shutdown())
  return {
    shutdown: () => {
      shutdownRequested()
      return closed
    },
    closed,
  }
}
