import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'

import {
  enrichForkedPrompt,
  WorkspaceConversationForksLive,
} from '@watchtower/core/application/commands/conversation-forks'
import { WorkspaceCheckoutsLive } from '@watchtower/core/application/commands/workspace-checkouts'
import { WorkspaceProjectSetupLive } from '@watchtower/core/application/commands/workspace-project-setup'
import { WorkspaceProjects, WorkspaceProjectsLive } from '@watchtower/core/application/commands/workspace-projects'
import {
  enrichSideChatPrompt,
  WorkspaceSideChats,
  WorkspaceSideChatsLive,
} from '@watchtower/core/application/commands/workspace-side-chats'
import {
  type AgentDriverFailure,
  type AgentSessionContext,
  InvalidDriverStateError,
} from '@watchtower/core/ports/agent-driver'
import type { CheckoutActions } from '@watchtower/core/ports/checkout-actions'
import { CheckoutInspection } from '@watchtower/core/ports/checkout-inspection'
import type { CheckoutResolver } from '@watchtower/core/ports/checkout-resolver'
import { HarnessInstallationGate } from '@watchtower/core/ports/harness-maintenance'
import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import { SideChatPersistence } from '@watchtower/core/ports/side-chat-persistence'
import type { SourceControlSettingsStore } from '@watchtower/core/ports/source-control-settings'
import type { TerminalHost } from '@watchtower/core/ports/terminal-host'
import { WorkspaceCheckouts } from '@watchtower/core/ports/workspace-checkouts'
import type { WorkspaceDevices } from '@watchtower/core/ports/workspace-devices'
import type { WorkspacePullRequests } from '@watchtower/core/ports/workspace-pull-requests'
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
import { ApplicationRpcGroup, BeaconRpcGroup, PanelRpcGroup } from '@watchtower/shared/rpc/application'
import { CheckoutInspectionRpcError } from '@watchtower/shared/rpc/checkout-inspection'
import { serverProtocolLayer } from '@watchtower/shared/rpc/port-protocol'
import { TerminalRpcError } from '@watchtower/shared/rpc/terminal'
import { pullRequestRpcMessages, WorkspacePullRequestRpcError } from '@watchtower/shared/rpc/workspace-pull-requests'
import { LedgerUnavailable } from '@watchtower/shared/schemas/ledger-status'
import type { WorkspaceCheckout } from '@watchtower/shared/schemas/workspace'
import * as Context from 'effect/Context'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as RpcServer from 'effect/rpc/RpcServer'
import * as Scope from 'effect/Scope'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'

import { createNativeApplicationCapabilities } from '@/platform/electron/main/application/native-capabilities.js'
import {
  BackgroundShell,
  type BackgroundShellHandle,
  backgroundShellLayer,
} from '@/platform/electron/main/background-shell.js'
import { dependencyRoot } from '@/platform/electron/main/dependency-root.js'
import { electronSecretCipherLayer } from '@/platform/electron/main/electron-secret-cipher.js'
import { acquireElectronUpdates } from '@/platform/electron/main/electron-updates.js'
import { armExitWatchdog } from '@/platform/electron/main/exit-probe.js'
import { trackLiveWorkers } from '@/platform/electron/main/exit-watchdog.js'
import { harnessLaunchersLayer } from '@/platform/electron/main/harness-launchers.js'
import { HarnessSettingsRefresh } from '@/platform/electron/main/harness-settings-refresh.js'
import {
  harnessSettingsFilePersistence,
  harnessSettingsStoreLayer,
} from '@/platform/electron/main/harness-settings-store.js'
import { LedgerMcpPrewarmLive } from '@/platform/electron/main/ledger-mcp-prewarm.js'
import { ledgerUnavailableCause, LedgerWorker } from '@/platform/electron/main/ledger-worker.js'
import { LifecycleEvents, LifecycleRelayLive } from '@/platform/electron/main/lifecycle-events.js'
import {
  capturePromiseRunner,
  loadDesktopConfig,
  type MainServices,
  makeMainRuntime,
} from '@/platform/electron/main/main-runtime.js'
import { acquireBrowserMcp, BrowserToolError } from '@/platform/electron/main/preview/browser-mcp.js'
import { WorkspacePreviews, workspacePreviewWindow } from '@/platform/electron/main/preview/electron-preview.js'
import {
  closeMainResources,
  createQuitCoordinator,
  MAIN_RESOURCE_BUDGETS,
  type MainResourcePhaseReport,
  MainResourcesUnconfirmed,
  settleWithin,
  shutdownPhaseRecord,
  startHarnessSnapshotStop,
} from '@/platform/electron/main/quit-coordinator.js'
import { RendererRpcFibers } from '@/platform/electron/main/renderer-rpc-fibers.js'
import { acpRegistryHandlers } from '@/platform/electron/main/rpc/acp-registry-handlers.js'
import { checkoutActionsHandlers } from '@/platform/electron/main/rpc/checkout-actions-handlers.js'
import { checkoutInspectionHandlers } from '@/platform/electron/main/rpc/checkout-inspection-handlers.js'
import { checkoutNavigationHandlers } from '@/platform/electron/main/rpc/checkout-navigation-handlers.js'
import { conversationForkHandlers } from '@/platform/electron/main/rpc/conversation-fork-handlers.js'
import { registerElectronRpc, type RpcWindowRole } from '@/platform/electron/main/rpc/electron.js'
import { externalEditorsHandlers } from '@/platform/electron/main/rpc/external-editors-handlers.js'
import { analyticsHandlers, configHandlers } from '@/platform/electron/main/rpc/handlers.js'
import { harnessAuthHandlers } from '@/platform/electron/main/rpc/harness-auth-handlers.js'
import { harnessInstallHandlers } from '@/platform/electron/main/rpc/harness-install-handlers.js'
import { harnessMaintenanceHandlers } from '@/platform/electron/main/rpc/harness-maintenance-handlers.js'
import { harnessSettingsHandlers } from '@/platform/electron/main/rpc/harness-settings-handlers.js'
import { ledgerHandlers } from '@/platform/electron/main/rpc/ledger-handlers.js'
import { lifecycleHandlers, LifecycleHub, lifecycleLayer } from '@/platform/electron/main/rpc/lifecycle.js'
import { nativeHandlers } from '@/platform/electron/main/rpc/native-handlers.js'
import { RpcInstrumentationLive } from '@/platform/electron/main/rpc/rpc-instrumentation.js'
import { shellHandlers } from '@/platform/electron/main/rpc/shell-handlers.js'
import { sourceControlHandlers } from '@/platform/electron/main/rpc/source-control-handlers.js'
import { terminalHandlers } from '@/platform/electron/main/rpc/terminal-handlers.js'
import { lifecycleEventFromWorker } from '@/platform/electron/main/rpc/worker-events.js'
import { workspaceDelegationHandlers } from '@/platform/electron/main/rpc/workspace-delegation-handlers.js'
import { workspaceDeviceHandlers } from '@/platform/electron/main/rpc/workspace-device-handlers.js'
import { workspaceHandlers } from '@/platform/electron/main/rpc/workspace-handlers.js'
import { workspacePreviewHandlers } from '@/platform/electron/main/rpc/workspace-preview-handlers.js'
import { workspacePullRequestHandlers } from '@/platform/electron/main/rpc/workspace-pull-request-handlers.js'
import { workspaceSideChatHandlers } from '@/platform/electron/main/rpc/workspace-side-chat-handlers.js'
import { ShutdownGate } from '@/platform/electron/main/shutdown-gate.js'
import {
  sourceControlSettingsFilePersistence,
  sourceControlSettingsStoreLayer,
} from '@/platform/electron/main/source-control-settings-store.js'
import { AppUpdates, updatesLayer } from '@/platform/electron/main/updates.js'
import { withChatReferences } from '@/platform/electron/main/workspace/chat-references.js'
import { resolveCheckoutPath } from '@/platform/electron/main/workspace/checkout-paths.js'
import { COACH_PROJECT_ID, ensureCoachProject } from '@/platform/electron/main/workspace/coach-project.js'
import { watchHarnessSettings } from '@/platform/electron/main/workspace/harness-refresh.js'
import { WorkspaceConnections, WorkspaceHost, WorkspaceHostLive } from '@/platform/electron/main/workspace/host.js'
import { withoutManagedProjectGit, withoutManagedRootGit } from '@/platform/electron/main/workspace/managed-roots.js'
import { createPromptReferenceFiles } from '@/platform/electron/main/workspace/prompt-references.js'
import {
  resolveGitCheckoutPath,
  resolveRegisteredCheckout,
  resolveRegisteredCheckoutPath,
  resolveWorkspaceTerminalTaskCwd,
} from '@/platform/electron/main/workspace/registered-checkouts.js'
import { ensureScratchProject } from '@/platform/electron/main/workspace/scratch-project.js'
import { WorktreeCheckouts } from '@/platform/electron/main/workspace/worktree-checkouts.js'
import { checkoutInspectionWorkerLayer } from '@/platform/electron/workers/checkout/client.js'
import { DbWorkerClient } from '@/platform/electron/workers/client.js'
import { DbWorkerLive, type DbWorkerRpc } from '@/platform/electron/workers/db-worker.js'
import { acquireLedgerMcp, ledgerMcpWithStdio } from '@/platform/mcp/ledger-endpoint.js'
import { LocalLedgerMcp } from '@/platform/mcp/local-ledger-mcp.js'
import { createLedgerMcpQueries } from '@/platform/mcp/query-api.js'

/**
 * Main process (ADR 0023): windows, dialogs, IPC plumbing, updates, and the
 * harness-agent surface. All data work — the ledger, the scan pipeline, and
 * every query-time view builder — lives on the db-worker thread behind
 * `DbWorkerClient`, so a scan or a heavy aggregation can never freeze the
 * main event loop (and with it every window). Window lifecycle and native
 * capabilities are registered here; renderer data access uses versioned RPC.
 */

/** Every worker thread from here on, so the exit watchdog can name the ones still alive after the quit. */
const liveWorkers = trackLiveWorkers()
/** The delayed harness-snapshot detection fiber: started once the main window shows, interrupted on quit. */
let harnessSnapshotStartup: Fiber.Fiber<void> | undefined
let harnessSnapshotDisposed = false
const rendererRoles = new WeakMap<Electron.WebContents, RpcWindowRole>()
/** Owns the renderer RPC server fibers; set once the app is ready (quit path). */
let rendererRpc: RendererRpcFibers['Service'] | undefined
let disposeRendererRpc: (() => void) | undefined
/** The shell's launch settings (dev renderer URL, AppImage path), read once through the main ConfigProvider. */
const desktop = loadDesktopConfig()
const appUpdatesLayer = Layer.unwrap(
  Effect.map(LifecycleEvents, lifecycle =>
    updatesLayer({
      currentVersion: app.getVersion(),
      source: acquireElectronUpdates({
        isPackaged: app.isPackaged,
        platform: process.platform,
        appPath: app.getAppPath(),
        executablePath: process.execPath,
        appImage: desktop.appImage,
        onInstallError: showUpdateInstallError,
      }),
      onChange: status => lifecycle.publishUnsafe({ _tag: 'UpdateChanged', status }),
      requestInstall: install => quitCoordinator.requestInstall(install),
    }),
  ),
)

const rendererLifecycleLayer = lifecycleLayer<AppUpdates | HarnessSnapshot | LedgerWorker>({
  epoch: randomUUID(),
  readSnapshot: {
    scanStatus: () => readWorkerSnapshot(worker => worker['store:status'](), { scanned: false }),
    scanActivity: () =>
      readWorkerSnapshot(worker => worker['scan:active'](), false).pipe(
        Effect.map(scanning => ({ scanning, progress: null, error: null })),
      ),
    currency: () => readWorkerSnapshot(worker => worker['currency:get'](), { code: 'USD', symbol: '$', rate: 1 }),
    updater: () => Effect.flatMap(AppUpdates, updates => updates.status),
    harnesses: () => Effect.flatMap(HarnessSnapshot, snapshot => snapshot.current()),
  },
}).pipe(Layer.provideMerge(appUpdatesLayer))

const sideChatStorageLayer = sideChatPersistenceLayer(join(app.getPath('userData'), 'workspace', 'side-chats'))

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

// Only the inert host is acquired at boot. Its worker, database and drivers stay lazy.
const workspaceHostLayer = Layer.effectContext(
  Effect.gen(function* () {
    const snapshot = yield* HarnessSnapshot
    const ledger = yield* LedgerWorker
    const previews = yield* WorkspacePreviews
    const sideChatStorage = yield* SideChatPersistence
    const chatReferenceFiles = createPromptReferenceFiles(
      join(app.getPath('userData'), 'workspace', PROMPT_REFERENCE_DIRECTORY),
    )
    const installationGate = yield* HarnessInstallationGate
    const setupActivity = yield* HarnessSetupActivity
    const lifecycle = yield* LifecycleEvents
    const worktrees = yield* WorktreeCheckouts
    const attachments = yield* PromptAttachments
    // Promise-only APIs (the MCP request handlers) run on the captured main services, never on mainRuntime itself.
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
          const manager = previews.manager
          return acquireBrowserMcp(
            {
              manager,
              context,
              artifactDirectory: join(app.getPath('userData'), 'workspace', 'browser-recordings'),
              host: () => {
                const window = BrowserWindow.getAllWindows().find(
                  window => rendererRoles.get(window.webContents) === 'app',
                )
                if (!window) throw new BrowserToolError({ message: 'Open Workspace to use the browser.' })
                return workspacePreviewWindow(manager, window.webContents)
              },
            },
            runPromise,
          ).pipe(
            Effect.map(prepared => ({
              ...prepared,
              // The browser endpoint keeps its stdio bridge for harnesses that accept only stdio servers.
              mcpEndpoints: prepared.mcpEndpoints.map(endpoint => ({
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
              })),
            })),
          )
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
        filename: join(app.getPath('userData'), 'workspace.db'),
        prewarmConnections: true,
        workerPath: join(__dirname, 'workspace-worker.js'),
        runtimeExecutable: process.execPath,
        // Leave headroom inside the 15-second quit ceiling for the worker and ledger drain.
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
).pipe(Layer.provide(WorkspaceCheckoutsLive(join(app.getPath('userData'), 'worktrees'))))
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
      persistence: sourceControlSettingsFilePersistence(join(app.getPath('userData'), 'source-control-settings.json')),
    }).pipe(Layer.provide(electronSecretCipherLayer())),
  ),
  Layer.provideMerge(WorktreeCheckouts.layer),
  Layer.provideMerge(PromptAttachmentsLive(join(app.getPath('userData'), 'workspace', 'attachments'))),
)

/** The application window's handlers. They hold no per-connection state, so they are built once (AppRpcHandlers). */
const appHandlers = Layer.mergeAll(
  workspaceHandlers<Effect.Services<ReturnType<typeof ensureScratchProject | typeof ensureCoachProject>>>({
    promptReferences: createPromptReferenceFiles(
      join(app.getPath('userData'), 'workspace', PROMPT_REFERENCE_DIRECTORY),
    ),
    chooseProjectDirectory: () =>
      Effect.tryPromise({
        try: async () => {
          const selected = await dialog.showOpenDialog({
            title: 'Open a Project',
            properties: ['openDirectory'],
          })
          return selected.canceled ? null : (selected.filePaths[0] ?? null)
        },
        catch: error => error,
      }),
    prepareScratchProject: store => ensureScratchProject(store, join(app.getPath('userData'), 'workspace', 'scratch')),
    prepareCoachProject: store => ensureCoachProject(store, join(app.getPath('userData'), 'workspace', 'coach')),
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
            const scratch = yield* ensureScratchProject(
              host.store,
              join(app.getPath('userData'), 'workspace', 'scratch'),
            )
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
  checkoutNavigationHandlers({ resolveCheckoutPath: resolveRegisteredCheckoutPath }),
  externalEditorsHandlers,
  workspaceDeviceHandlers(),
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
  ledgerHandlers({ revealFile: filename => Effect.sync(() => shell.showItemInFolder(filename)) }),
)

/**
 * The application handlers, built once on the first application connection in the scope of the main runtime and
 * shared by every later one (a reload, a second window). Only the role and sender handlers are built per connection.
 */
class AppRpcHandlers extends Context.Service<
  AppRpcHandlers,
  { readonly context: Effect.Effect<Context.Context<Layer.Success<typeof appHandlers>>> }
>()('watchtower/main/AppRpcHandlers') {}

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
  filename: join(app.getPath('userData'), 'ledger.db'),
  spawn: Effect.gen(function* () {
    const config = yield* AppConfig
    const lifecycle = yield* LifecycleEvents
    const dataDir = app.getPath('userData')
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
    clientVersion: app.getVersion(),
    appPath: dependencyRoot(app.getAppPath(), app.isPackaged),
    cacheDir: join(app.getPath('userData'), 'cache'),
    harnessSettings: Layer.unwrap(
      Effect.map(LifecycleEvents, lifecycle =>
        harnessSettingsStoreLayer({
          persistence: harnessSettingsFilePersistence(join(app.getPath('userData'), 'harness-settings.json')),
          onChange: settings => lifecycle.publishUnsafe({ _tag: 'HarnessSettingsChanged', settings }),
        }),
      ),
    ).pipe(Layer.provide(electronSecretCipherLayer())),
    acpRegistryUserDataDir: app.getPath('userData'),
    harnessUserDataDir: app.getPath('userData'),
    harnessLaunchers: harnessLaunchersLayer({
      antigravity: makeAntigravityLauncher({ userData: app.getPath('userData') }),
    }),
  },
  {},
  appRpcHandlersLayer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        workspaceLayer,
        Layer.unwrap(
          Effect.map(LedgerWorker, ledger =>
            backgroundShellLayer({
              onRendererWindow: (window, role) => rendererRoles.set(window.webContents, role),
              preloadPath: join(__dirname, '../preload/index.js'),
              rendererUrl: desktop.rendererUrl,
              rendererDir: join(__dirname, '../renderer'),
              iconPath: app.isPackaged
                ? join(process.resourcesPath, 'icon.png')
                : join(__dirname, '../../build/icon.png'),
              createMainWindow: createWindow,
              requestScan: () =>
                void ledger
                  .currentUnsafe()
                  ?.call({ tag: 'scan:start', payload: {} })
                  .catch(() => {}),
            }),
          ),
        ),
        // The hub subscribes to the lifecycle topic as the graph builds; events published earlier are replayed to it.
        LifecycleRelayLive.pipe(Layer.provideMerge(rendererLifecycleLayer)),
        RendererRpcFibers.layer,
        TerminalHostLive,
        // The launch prewarms the ledger MCP endpoint below; this prewarms it again after a rebuild.
        LedgerMcpPrewarmLive,
      ),
    ),
    Layer.provideMerge(Layer.merge(ledgerWorkerLayer, WorkspacePreviews.layer)),
  ),
)
/** Tray + floating orb + hide-on-close (set once the app is ready). */
let backgroundShell: BackgroundShellHandle | null = null

// One Watchtower per profile: with the app living in the tray, launching it
// again must bring the existing window back rather than boot a second ledger
// owner. The e2e suite runs each launch on its own `--user-data-dir`, so its
// instances never contend for this lock.
const hasInstanceLock = app.requestSingleInstanceLock()
if (!hasInstanceLock) app.quit()
app.on('second-instance', () => backgroundShell?.showMainWindow())
// Renderers never open their own windows; external links go through the http(s)-only shell RPC.
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
})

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

/** Starts the connection catalog's harness detection shortly after the first paint. */
function startHarnessSnapshot(): void {
  if (harnessSnapshotDisposed || harnessSnapshotStartup) return
  harnessSnapshotStartup = mainRuntime.runFork(
    Effect.flatMap(HarnessSnapshot, snapshot =>
      Effect.sleep(Duration.millis(1500)).pipe(
        Effect.andThen(snapshot.start()),
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => snapshot.shutdown()),
      ),
    ).pipe(Effect.catchCause(() => Effect.void)),
  )
}

/** Runs during quit, before the main runtime is disposed. */
async function stopHarnessSnapshot(): Promise<void> {
  harnessSnapshotDisposed = true
  if (harnessSnapshotStartup) await mainRuntime.runPromise(Fiber.interrupt(harnessSnapshotStartup))
}

// Dev/standalone windows get the generated brand icon (ADR 0015); packaged
// builds carry it in the exe/dmg/AppImage, and build/ isn't shipped (files:
// out/**), so this resolves to no icon at runtime.
const devIcon = join(__dirname, '../../build/icon.png')

function createWindow(): BrowserWindow {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    show: false,
    autoHideMenuBar: true,
    ...(existsSync(devIcon) ? { icon: devIcon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  rendererRoles.set(mainWindow.webContents, 'app')
  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
    startHarnessSnapshot()
  })
  backgroundShell?.attachMainWindow(mainWindow)

  if (desktop.rendererUrl) {
    mainWindow.loadURL(desktop.rendererUrl)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return mainWindow
}

app.whenReady().then(async () => {
  if (!hasInstanceLock) return
  const dataDir = app.getPath('userData')
  try {
    await initOperationalLog({ logDir: join(dataDir, 'logs'), isPackaged: app.isPackaged })
  } catch {
    /* logging must never break boot */
  }
  // The data plane boots first: the worker owns the ledger from here on —
  // requests simply queue on its port until its synchronous init finishes.
  // AppConfig reads the environment once through the main runtime's
  // ConfigProvider; the worker receives its paths (see the db worker client
  // below), so both isolates use one record without the worker reading the
  // environment again.
  const fibers = await mainRuntime.runPromise(RendererRpcFibers)
  rendererRpc = fibers
  const ledger = await mainRuntime.runPromise(LedgerWorker)
  const db = await mainRuntime.runPromise(ledger.start)
  const previews = (await mainRuntime.runPromise(WorkspacePreviews)).manager
  const appRpc = await mainRuntime.runPromise(AppRpcHandlers)
  const dbWorker = DbWorkerLive(db.rpc)
  const ledgerQueries = createLedgerMcpQueries(db)
  const nativeCapabilities = createNativeApplicationCapabilities({
    workerReady: ledger.awaitReady,
    ledgerQueries,
    requestCsvFolder: outputPath => db.call({ tag: 'export:csv', payload: { outputPath } }),
    version: app.getVersion(),
    skillDirectory: join(homedir(), '.agents', 'skills'),
    exportDirectory: () => {
      try {
        return app.getPath('documents')
      } catch {
        return homedir()
      }
    },
    showSaveDialog: options => dialog.showSaveDialog(options),
  })
  // The application's handlers are built once (AppRpcHandlers). These are built per connection with the role and sender
  // handlers, as before.
  const sharedHandlers = Layer.mergeAll(
    configHandlers(
      Effect.flatMap(LifecycleHub, hub => hub.currentConfigRevision),
      Effect.flatMap(LifecycleHub, hub => hub.currentLedgerGeneration),
    ),
    lifecycleHandlers,
    nativeHandlers(nativeCapabilities),
  )
  disposeRendererRpc = registerElectronRpc({
    ipcMain,
    resolveRole: ({ webContents, url }) => {
      const role = rendererRoles.get(webContents)
      if (!role) return undefined
      const filename = { app: 'index.html', panel: 'orb-panel.html', beacon: 'orb.html' }[role]
      const rendererUrl = desktop.rendererUrl
      const expected = rendererUrl
        ? role === 'app'
          ? new URL(rendererUrl).href
          : new URL(filename, `${rendererUrl.replace(/\/$/, '')}/`).href
        : pathToFileURL(join(__dirname, '../renderer', filename)).href
      return new URL(url).href === expected ? role : undefined
    },
    onConnection: (port, role, sender) => {
      const handlers = Layer.mergeAll(
        analyticsHandlers(role === 'panel' ? 'panel' : 'app'),
        sharedHandlers,
        shellHandlers(sender),
      ).pipe(Layer.provide(dbWorker))
      const protocol = serverProtocolLayer(port)
      // RpcInstrumentation opens each request's span with its group and method, so the server's own span, which
      // would add a second record per request and only knows the method, stays off.
      const options = { disableTracing: true, disableFatalDefects: true } as const
      const provideHandlers = Effect.provide(Layer.mergeAll(handlers, protocol, RpcInstrumentationLive))
      let program: Effect.Effect<
        never,
        never,
        | LifecycleHub
        | MainServices
        | AppUpdates
        | BackgroundShell
        | WorkspaceHost
        | WorkspaceProjects
        | CheckoutResolver
        | CheckoutInspection
        | CheckoutActions
        | TerminalHost
        | WorkspaceDevices
        | WorkspacePullRequests
        | WorkspaceSideChats
        | SourceControlSettingsStore
      >
      switch (role) {
        case 'app':
          program = Effect.flatMap(appRpc.context, shared =>
            RpcServer.make(ApplicationRpcGroup, options).pipe(
              Effect.provide(workspacePreviewHandlers(previews, sender)),
              Effect.provide(shared),
            ),
          ).pipe(provideHandlers)
          break
        case 'panel':
          program = RpcServer.make(PanelRpcGroup, options).pipe(provideHandlers)
          break
        case 'beacon':
          program = RpcServer.make(BeaconRpcGroup, options).pipe(provideHandlers)
          break
      }
      const fiber = mainRuntime.runSync(fibers.serve(program))
      return () => fiber.interruptUnsafe()
    },
  })
  backgroundShell = await mainRuntime.runPromise(BackgroundShell)
  createWindow()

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

  // The worker queues requests until its synchronous init finishes, so the
  // window can paint immediately. A damaged ledger file does not stop the app:
  // LedgerWorker logs it once, Workspace runs as usual and the ledger screens
  // offer the rebuild. Any other boot failure cannot heal — surface it once and
  // quit instead of serving IPC errors forever. The worker is never respawned
  // in that case (client policy).
  void ledgerReady.then(undefined, err => {
    if (err instanceof LedgerUnavailable) return
    safeLogOperationalEvent('error', 'boot.error', { code: logCodeFor(err, 'boot-failed') })
    safeLogOperationalEvent('error', 'worker.error', { op: 'worker', code: logCodeFor(err, 'boot-failed') }, 'worker')
    dialog.showErrorBox(
      'Watchtower',
      `The local data layer failed to start and the app cannot continue.\n\n${err instanceof Error ? err.message : String(err)}`,
    )
    app.quit()
  })

  // macOS dock click: bring the (possibly hidden) window back.
  app.on('activate', () => backgroundShell?.showMainWindow())
})

app.on('window-all-closed', () => {
  // Living in the tray: with no window left (the orb disabled) the app keeps
  // running until the user quits from the tray.
  if (backgroundShell?.keepsRunning()) return
  if (process.platform !== 'darwin') app.quit()
})

// Wait for the owned resources before allowing Electron to exit. Repeated
// quit requests during cleanup share this shutdown instead of closing early.
function showUpdateInstallError(): void {
  dialog.showErrorBox(
    'Watchtower update',
    'The update could not be installed. Download the latest release from https://github.com/Pasquale-Favella/watchtower/releases/latest and install it manually. Your local data is retained.',
  )
  app.exit(1)
}

/** Renderer RPC requests in flight get this long to unwind before the data plane closes under them. */
const RENDERER_RPC_DRAIN_MS = 1_500
/** The native file search runs indexer and watcher threads; the process must not exit while they run. */
const NATIVE_SEARCH_DISPOSE_MS = 3_000
/**
 * The harness snapshot stops from the start of the quit until the producers phase would end at the latest, so its
 * probe teardowns get the renderer drain and native search time too while the quit's worst case stays the same.
 */
const HARNESS_SNAPSHOT_STOP_MS = RENDERER_RPC_DRAIN_MS + NATIVE_SEARCH_DISPOSE_MS + MAIN_RESOURCE_BUDGETS.producersMs

function logShutdownPhases(phases: ReadonlyArray<MainResourcePhaseReport>): void {
  for (const report of phases) {
    const record = shutdownPhaseRecord(report, error => logCodeFor(error))
    safeLogOperationalEvent(record.level, 'app.shutdown.phase', record.fields)
  }
}

const quitCoordinator = createQuitCoordinator({
  markQuitting: () => backgroundShell?.markQuitting(),
  cleanup: async () => {
    // From here on no agent or CLI process starts: guarded work in flight (connection inspections, probes) is
    // interrupted and new spawns are refused, so nothing started after the quit began counts against its budgets.
    await mainRuntime.runPromise(Effect.flatMap(ShutdownGate, gate => gate.begin)).catch(() => {})
    const harnessSnapshot = startHarnessSnapshotStop(stopHarnessSnapshot, HARNESS_SNAPSHOT_STOP_MS)
    disposeRendererRpc?.()
    await mainRuntime.runPromise(Effect.flatMap(WorkspacePreviews, previews => previews.dispose)).catch(() => {})
    if (rendererRpc) await settleWithin(mainRuntime.runPromise(rendererRpc.interruptAll), RENDERER_RPC_DRAIN_MS)
    await settleWithin(nativePromptPathSearch.dispose(), NATIVE_SEARCH_DISPOSE_MS)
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
  },
  quit: () => app.quit(),
  installFailed: showUpdateInstallError,
  released: () => armExitWatchdog(liveWorkers),
})
app.on('before-quit', quitCoordinator.beforeQuit)
