import { randomUUID } from 'node:crypto'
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
import { safeLogOperationalEvent } from '@watchtower/infrastructure/logging/operational-log'
import { IdGeneratorLive } from '@watchtower/infrastructure/platform/id-generator-live'
import { TerminalHostLive } from '@watchtower/infrastructure/terminal/terminal-host'
import { CheckoutActionsLive } from '@watchtower/infrastructure/workspace/checkout-actions'
import { WorkspaceDevicesLive } from '@watchtower/infrastructure/workspace/devices'
import { ForgePullRequestAdaptersLive } from '@watchtower/infrastructure/workspace/forges/index'
import { PromptAttachments, PromptAttachmentsLive } from '@watchtower/infrastructure/workspace/prompt-attachments'
import { WorkspacePullRequestsLive } from '@watchtower/infrastructure/workspace/pull-requests'
import { sideChatPersistenceLayer } from '@watchtower/infrastructure/workspace/side-chat-store'
import { PROMPT_REFERENCE_DIRECTORY } from '@watchtower/shared/prompt-links'
import { withReplyContext } from '@watchtower/shared/reply-links'
import { CheckoutInspectionRpcError } from '@watchtower/shared/rpc/checkout-inspection'
import type { ServerBootstrap } from '@watchtower/shared/rpc/host'
import { TerminalRpcError } from '@watchtower/shared/rpc/terminal'
import { pullRequestRpcMessages, WorkspacePullRequestRpcError } from '@watchtower/shared/rpc/workspace-pull-requests'
import type { WorkspaceCheckout } from '@watchtower/shared/schemas/workspace'
import * as Context from 'effect/Context'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as FetchHttpClient from 'effect/http/FetchHttpClient'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Scope from 'effect/Scope'

import { harnessLaunchersLayer } from './harness-launchers.js'
import { HarnessSettingsRefresh } from './harness-settings-refresh.js'
import { harnessSettingsFilePersistence, harnessSettingsStoreLayer } from './harness-settings-store.js'
import { HostCapabilities, HostCapabilitiesLive, hostSecretCipherLayer } from './host/host-capabilities.js'
import { HostUpdateStatus } from './host/host-updates.js'
import { LedgerMcpPrewarmLive } from './ledger-mcp-prewarm.js'
import { ledgerUnavailableCause, LedgerWorker } from './ledger-worker.js'
import { LifecycleEvents, LifecycleRelayLive } from './lifecycle-events.js'
import { capturePromiseRunner, type MainServices, makeMainRuntime } from './main-runtime.js'
import { acquireLedgerMcp, ledgerMcpWithStdio } from './mcp/ledger-endpoint.js'
import { createLedgerMcpQueries } from './mcp/query-api.js'
import { acpRegistryHandlers } from './rpc/acp-registry-handlers.js'
import { automationHandlers } from './rpc/automation-handlers.js'
import { checkoutActionsHandlers } from './rpc/checkout-actions-handlers.js'
import { checkoutInspectionHandlers } from './rpc/checkout-inspection-handlers.js'
import { checkoutNavigationHandlers } from './rpc/checkout-navigation-handlers.js'
import { conversationForkHandlers } from './rpc/conversation-fork-handlers.js'
import { directorHandlers } from './rpc/director-handlers.js'
import { externalEditorsHandlers } from './rpc/external-editors-handlers.js'
import { harnessAuthHandlers } from './rpc/harness-auth-handlers.js'
import { harnessMaintenanceHandlers } from './rpc/harness-maintenance-handlers.js'
import { harnessSettingsHandlers } from './rpc/harness-settings-handlers.js'
import { ledgerHandlers } from './rpc/ledger-handlers.js'
import { lifecycleLayer } from './rpc/lifecycle.js'
import { orbChatsHandlers } from './rpc/orb-chats-handlers.js'
import { sourceControlHandlers } from './rpc/source-control-handlers.js'
import { terminalHandlers } from './rpc/terminal-handlers.js'
import { lifecycleEventFromWorker } from './rpc/worker-events.js'
import { workspaceDelegationHandlers } from './rpc/workspace-delegation-handlers.js'
import { workspaceDeviceHandlers } from './rpc/workspace-device-handlers.js'
import { workspaceHandlers } from './rpc/workspace-handlers.js'
import { workspacePullRequestHandlers } from './rpc/workspace-pull-request-handlers.js'
import { workspaceSideChatHandlers } from './rpc/workspace-side-chat-handlers.js'
import {
  sourceControlSettingsFilePersistence,
  sourceControlSettingsStoreLayer,
} from './source-control-settings-store.js'
import { checkoutInspectionWorkerLayer } from './workers/checkout/client.js'
import { DbWorkerClient } from './workers/client.js'
import { type DbWorkerRpc } from './workers/db-worker.js'
import { withChatReferences } from './workspace/chat-references.js'
import { resolveCheckoutPath } from './workspace/checkout-paths.js'
import { COACH_PROJECT_ID, ensureCoachProject } from './workspace/coach-project.js'
import { DIRECTOR_PROJECT_ID } from './workspace/director-project.js'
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

/** Keeps agent processes the app starts on its own from competing with the first window. */
const AGENT_WARM_UP_DELAY = Duration.seconds(5)

export interface ServerRuntimeOptions {
  readonly bootstrap: ServerBootstrap
  /** A desktop shell will attach: capability calls wait for it instead of failing at once. */
  readonly expectHost: boolean
}

/** The server's one runtime (ADR 0060). */
export function makeServerRuntime(options: ServerRuntimeOptions) {
  const { bootstrap } = options
  const dataDir = bootstrap.dataDir
  const directorDirectory = join(dataDir, 'workspace', 'director')
  // Shared by reference: every layer below reads the one instance the endpoint attaches the shell to.
  const hostCapabilitiesLayer = HostCapabilitiesLive({ expectHost: options.expectHost })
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

  /** Without a shell the session starts without a browser. */
  const browserEndpoint = (
    hostCapabilities: HostCapabilities['Service'],
    context: AgentSessionContext,
  ): Effect.Effect<AgentSessionContext, never, Scope.Scope> =>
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
      const hostCapabilities = yield* HostCapabilities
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
            // Director only answers other chats, so it gets no browser.
            if (context.projectId === DIRECTOR_PROJECT_ID) return Effect.succeed(context)
            return browserEndpoint(hostCapabilities, context)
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
          directorStdio: endpoint => ({
            command: process.execPath,
            args: [join(__dirname, 'director-mcp-proxy.js')],
            env: [
              { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
              { name: 'WATCHTOWER_DIRECTOR_MCP_URL', value: endpoint.url },
              { name: 'WATCHTOWER_DIRECTOR_MCP_TOKEN', value: endpoint.token },
            ],
          }),
          directorDirectory,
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
              // An unreadable cited chat is marked unavailable, never fatal.
              Effect.flatMap(prompt => withChatReferences(prompt, store, chatReferenceFiles)),
              // A reply only names the response it answers; the response itself stays in the history.
              Effect.map(prompt => withReplyContext(prompt, claim.conversationId)),
            ),
          resolveAttachments: references =>
            attachments.resolve(references).pipe(
              // A saved attachment is missing or failed integrity validation.
              Effect.mapError(error => new InvalidDriverStateError({ operation: 'submit', cause: error })),
            ),
          filename: join(dataDir, 'workspace.db'),
          prewarmDelay: AGENT_WARM_UP_DELAY,
          workerPath: join(__dirname, 'workspace-worker.js'),
          runtimeExecutable: process.execPath,
          // Leave headroom inside the shell's quit ceiling for the worker and ledger drain.
          closeDeadlineMs: 3_000,
          closeTimeoutMs: 2_000,
          loadConnectionCatalog: () => loadHarnessConnectionCatalog(snapshot, process.execPath),
          // Sign-in, sign-out and instance removal stop and wait for these sessions; a provider being set up refuses new
          // ones.
          trackInstanceSession: (instanceId, stop) =>
            setupActivity
              .trackSession(instanceId, stop)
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
  ).pipe(Layer.provide(Layer.merge(sideChatStorageLayer, hostCapabilitiesLayer)))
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

  const appHandlers = Layer.unwrap(
    Effect.map(HostCapabilities, hostCapabilities =>
      Layer.mergeAll(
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
            openPath: path => hostCapabilities.openPath(path),
            openExternal: url => hostCapabilities.openExternal(url),
            reveal: path => hostCapabilities.reveal(path),
            chooseSavePath: name =>
              hostCapabilities.saveDialog({ title: 'Save file copy', defaultPath: join(bootstrap.downloadsDir, name) }),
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
        directorHandlers,
        orbChatsHandlers,
        automationHandlers,
        Layer.unwrap(
          Effect.map(
            Effect.flatMap(HarnessSettingsRefresh, installed => installed.current),
            refresh => harnessSettingsHandlers(Option.isSome(refresh) ? { refresh: refresh.value } : {}),
          ),
        ),
        harnessMaintenanceHandlers(),
        acpRegistryHandlers(),
        harnessAuthHandlers(),
        ledgerHandlers({ revealFile: filename => hostCapabilities.reveal(filename) }),
      ),
    ),
  )

  /**
   * Built once, on the first application connection, and shared by every later one (a reload, a second window): they
   * hold no per-connection state.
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
      firstHarnessProbeDelay: AGENT_WARM_UP_DELAY,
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
          // The launch prewarms the ledger MCP endpoint; this prewarms it again after a rebuild.
          LedgerMcpPrewarmLive,
          hostCapabilitiesLayer,
        ),
      ),
      Layer.provideMerge(ledgerWorkerLayer),
    ),
  )

  /** A damaged or rebuilding ledger reads as `whileUnavailable`: the window shows the ledger's own state. */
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

  /** The lifecycle hub projects these events to each authenticated window role. */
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

  return { runtime: mainRuntime, AppRpcHandlers }
}
