import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import {
  closeOperationalLog,
  initOperationalLog,
  logCodeFor,
  OperationalLogLoggerLayer,
  safeLogOperationalEvent,
} from '@watchtower/infrastructure/logging/operational-log'
import { NodePlatformLive } from '@watchtower/infrastructure/platform/platform-live'
import { CommandRunnerLive } from '@watchtower/infrastructure/process/command-runner'
import { RendererRpcFibers } from '@watchtower/infrastructure/rpc/rpc-fibers'
import { RpcInstrumentationLive } from '@watchtower/infrastructure/rpc/rpc-instrumentation'
import { createQuitCoordinator, settleWithin } from '@watchtower/infrastructure/runtime/quit-coordinator'
import {
  DesktopApplicationRpcGroup,
  DesktopBeaconRpcGroup,
  DesktopPanelRpcGroup,
} from '@watchtower/shared/rpc/application'
import {
  HostCapabilityError,
  SERVER_RPC_PATH,
  type ServerBootstrap,
  type ServerFatalCode,
} from '@watchtower/shared/rpc/host'
import { serverProtocolLayer } from '@watchtower/shared/rpc/port-protocol'
import * as Cause from 'effect/Cause'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as Option from 'effect/Option'
import * as Queue from 'effect/Queue'
import * as RpcServer from 'effect/rpc/RpcServer'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { app, BrowserWindow, dialog, ipcMain, powerMonitor } from 'electron'

import {
  BackgroundShell,
  type BackgroundShellHandle,
  backgroundShellLayer,
} from '@/platform/electron/main/background-shell.js'
import { dependencyRoot } from '@/platform/electron/main/dependency-root.js'
import { loadDesktopConfig } from '@/platform/electron/main/desktop-config.js'
import { electronSecretCipherLayer } from '@/platform/electron/main/electron-secret-cipher.js'
import { acquireElectronUpdates } from '@/platform/electron/main/electron-updates.js'
import { armExitWatchdog } from '@/platform/electron/main/exit-probe.js'
import { trackLiveWorkers } from '@/platform/electron/main/exit-watchdog.js'
import { NetworkCostLive } from '@/platform/electron/main/network-cost.js'
import { acquireBrowserMcp, BrowserToolError } from '@/platform/electron/main/preview/browser-mcp.js'
import { WorkspacePreviews, workspacePreviewWindow } from '@/platform/electron/main/preview/electron-preview.js'
import {
  type ElectronRpcRegistration,
  registerElectronRpc,
  type RpcWindowRole,
} from '@/platform/electron/main/rpc/electron.js'
import { shellHandlers } from '@/platform/electron/main/rpc/shell-handlers.js'
import { updatesHandlers } from '@/platform/electron/main/rpc/updates-handlers.js'
import { workspacePreviewHandlers } from '@/platform/electron/main/rpc/workspace-preview-handlers.js'
import { hostCapabilityHandlers } from '@/platform/electron/main/server/host-capability-handlers.js'
import { ServerConnectionError } from '@/platform/electron/main/server/server-host.js'
import { ServerProcessError } from '@/platform/electron/main/server/server-process.js'
import {
  ServerSupervisor,
  ServerSupervisorLive,
  type ServerSupervisorService,
} from '@/platform/electron/main/server/server-supervisor.js'
import { AppUpdates, AutomaticUpdateChecks, updatesLayer } from '@/platform/electron/main/updates.js'

/**
 * The desktop shell (ADR 0060): windows, the tray and orb, native dialogs, the OS secret store, the Workspace browser
 * and the updater. Everything else — the usage ledger, the Workspace engine, the harnesses and the local MCP
 * endpoints — runs in the Watchtower server, a child process this shell launches with Electron's own runtime and
 * attaches to as its host. Windows reach both: the preload routes each request to the process that serves it.
 */

/** Every worker thread from here on, so the exit watchdog can name the ones still alive after the quit. */
const liveWorkers = trackLiveWorkers()
const rendererRoles = new WeakMap<Electron.WebContents, RpcWindowRole>()
/** The shell's launch settings (dev renderer URL, AppImage path, server entry), read once. */
const desktop = loadDesktopConfig()
/** Tray + floating orb + hide-on-close; null until the server serves, while the window is already open. */
let backgroundShell: BackgroundShellHandle | null = null
/** The latest application window. */
let mainWindow: BrowserWindow | undefined
let rendererRpc: ElectronRpcRegistration | undefined
let quitting = false

/** The server's graceful stop (drain, shutdown request, exit): its own close budget plus headroom, inside the quit
 *  ceiling. */
const SERVER_STOP_MS = 12_000
/** Window connections get this long to unwind before the server closes under them. */
const RENDERER_RPC_DRAIN_MS = 1_500

// One Watchtower per profile: with the app living in the tray, launching it again must bring the existing window back
// rather than boot a second ledger owner. The e2e suite runs each launch on its own `--user-data-dir`, so its instances
// never contend for this lock.
const hasInstanceLock = app.requestSingleInstanceLock()
if (!hasInstanceLock) app.quit()
app.on('second-instance', showMainWindow)
// macOS dock click: bring the (possibly hidden) window back.
app.on('activate', showMainWindow)
// Renderers never open their own windows; external links go through the http(s)-only shell RPC.
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
})

// Development builds load the icon from the source tree; packaged builds carry it in the exe/dmg/AppImage, and
// build/ isn't shipped (files: out/**), so this resolves to no icon at runtime.
const devIcon = join(__dirname, '../../build/icon.png')

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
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

  mainWindow = window
  rendererRoles.set(window.webContents, 'app')
  window.on('ready-to-show', () => window.show())
  backgroundShell?.attachMainWindow(window)

  if (desktop.rendererUrl) {
    window.loadURL(desktop.rendererUrl)
  } else {
    window.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return window
}

/** Brings the application window back, also while the app still starts and has no background shell. */
function showMainWindow(): void {
  if (backgroundShell) backgroundShell.showMainWindow()
  else if (mainWindow?.isDestroyed()) {
    if (!quitting) createWindow()
  } else if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
}

const generateToken = (): string => randomBytes(32).toString('base64url')

function userDirectory(name: 'documents' | 'downloads'): string {
  try {
    return app.getPath(name)
  } catch {
    return homedir()
  }
}

/** Emits each time the machine wakes from sleep. */
const machineResumed = Stream.callback<undefined>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const resumed = (): void => void Queue.offerUnsafe(queue, undefined)
      powerMonitor.on('resume', resumed)
      return resumed
    }),
    resumed => Effect.sync(() => powerMonitor.off('resume', resumed)),
  ),
)

/** The shell's services: the supervised server, its windows' RPC fibers, the previews and their browser, the tray and
 *  the updater. */
function makeDesktopRuntime(bootstrap: ServerBootstrap) {
  const dataDir = bootstrap.dataDir
  /** The Workspace browser endpoint for one Agent Session, served from the application window's previews. */
  const browserSessionLayer = Layer.effect(
    BrowserSessions,
    Effect.gen(function* () {
      const previews = yield* WorkspacePreviews
      const context = yield* Effect.context<never>()
      const runPromise = Effect.runPromiseWith(context)
      return BrowserSessions.of(session =>
        acquireBrowserMcp(
          {
            manager: previews.manager,
            context: session,
            artifactDirectory: join(dataDir, 'workspace', 'browser-recordings'),
            host: () => {
              const window = BrowserWindow.getAllWindows().find(
                window => rendererRoles.get(window.webContents) === 'app',
              )
              if (!window) throw new BrowserToolError({ message: 'Open Workspace to use the browser.' })
              return workspacePreviewWindow(previews.manager, window.webContents)
            },
          },
          runPromise,
        ).pipe(Effect.mapError(() => new HostCapabilityError({ code: 'unavailable' }))),
      )
    }),
  )

  const serverLayer = ServerSupervisorLive({
    launch: {
      entry: desktop.serverEntry ?? join(__dirname, '../server/bin.js'),
      execPath: process.execPath,
      bootstrap,
      log: app.isPackaged ? undefined : chunk => Effect.sync(() => process.stderr.write(chunk)),
    },
    hostToken: bootstrap.tokens.host,
    capabilities: Layer.unwrap(
      Effect.map(BrowserSessions, browserSession => hostCapabilityHandlers({ browserSession })),
    ).pipe(Layer.provide(electronSecretCipherLayer())),
    stopBudget: SERVER_STOP_MS,
  }).pipe(Layer.provide(Layer.merge(browserSessionLayer, NodePlatformLive)))

  const automaticChecksLayer = Layer.effect(
    AutomaticUpdateChecks,
    Effect.map(ServerSupervisor, server =>
      AutomaticUpdateChecks.of({
        // The toggle is a Harness Setting: each server generation streams it, the latest one wins.
        enabled: server.generations.pipe(
          Stream.switchMap(generation =>
            generation.host['host:updates:automatic-checks']().pipe(Stream.catchCause(() => Stream.empty)),
          ),
        ),
      }),
    ),
  )

  const appUpdatesLayer = updatesLayer({
    currentVersion: app.getVersion(),
    source: acquireElectronUpdates({
      isPackaged: app.isPackaged,
      platform: process.platform,
      appPath: app.getAppPath(),
      executablePath: process.execPath,
      appImage: desktop.appImage,
      onInstallError: showUpdateInstallError,
    }),
    installRecordPath: join(dataDir, 'update-install.json'),
    resumed: machineResumed,
    requestInstall: install => quitCoordinator.requestInstall(install),
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        automaticChecksLayer,
        NodeFileSystem.layer,
        NetworkCostLive(process.platform).pipe(Layer.provide(CommandRunnerLive), Layer.provide(NodePlatformLive)),
      ),
    ),
  )

  /** The server carries the update status to every window. A restarted one starts from an idle status, so each
   *  generation is told the current status, then its changes. */
  const publishUpdatesLayer = Layer.effectDiscard(
    Effect.gen(function* () {
      const server = yield* ServerSupervisor
      const updates = yield* AppUpdates
      yield* server.generations.pipe(
        Stream.switchMap(({ host }) =>
          Stream.mapEffect(updates.changes, status => Effect.ignoreCause(host['host:updates:publish']({ status }))),
        ),
        Stream.runDrain,
        Effect.forkScoped,
      )
    }),
  )

  const backgroundLayer = Layer.unwrap(
    Effect.map(ServerSupervisor, server => {
      const runFork = Effect.runForkWith(Context.empty())
      return backgroundShellLayer({
        onRendererWindow: (window, role) => rendererRoles.set(window.webContents, role),
        preloadPath: join(__dirname, '../preload/index.js'),
        rendererUrl: desktop.rendererUrl,
        rendererDir: join(__dirname, '../renderer'),
        iconPath: app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, '../../build/icon.png'),
        createMainWindow: createWindow,
        requestScan: () => {
          runFork(Effect.ignore(server.use(host => host['scan:start']({}))))
        },
      })
    }),
  )

  return ManagedRuntime.make(
    Layer.mergeAll(publishUpdatesLayer, backgroundLayer, RendererRpcFibers.layer).pipe(
      Layer.provideMerge(appUpdatesLayer),
      Layer.provideMerge(serverLayer),
      Layer.provideMerge(WorkspacePreviews.layer),
      // Effect logs (RPC boundaries, the server's restarts) land in the shell's operational log.
      Layer.provideMerge(OperationalLogLoggerLayer),
    ),
  )
}

/** The browser endpoint the server asks for, per Agent Session. */
class BrowserSessions extends Context.Service<
  BrowserSessions,
  Parameters<typeof hostCapabilityHandlers>[0]['browserSession']
>()('watchtower/main/BrowserSessions') {}

type DesktopRuntime = ReturnType<typeof makeDesktopRuntime>
let desktopRuntime: DesktopRuntime | undefined

function fatal(title: string, message: string): void {
  if (quitting) return
  quitting = true
  dialog.showErrorBox(title, message)
  app.quit()
}

/** What the shell tells the user when the server stops on a failure it reported. */
const serverFatalMessages: Record<ServerFatalCode, string> = {
  'bootstrap-invalid': 'The app could not hand its settings to the local data layer.',
  'data-dir-locked': 'Another Watchtower process is using this data folder. Close it and start Watchtower again.',
  'start-failed': 'The local data layer failed to start and the app cannot continue.',
  'boot-failed': 'The local data layer failed and the app cannot continue.',
}

/** The dialog text for a server that could not start. */
function serverStartFailure(cause: Cause.Cause<unknown>): string {
  const error = Option.getOrUndefined(Cause.findErrorOption(cause))
  if (error instanceof ServerProcessError && error.fatal) return serverFatalMessages[error.fatal]
  if (error instanceof ServerConnectionError) return 'The app could not connect to its local data layer.'
  return serverFatalMessages['start-failed']
}

/**
 * Follows the supervised server: a crash is restarted by the supervisor, but a server that reported a failure it cannot
 * recover from, or one that could not be restarted, ends the app.
 */
const watchServer = (server: ServerSupervisorService) =>
  SubscriptionRef.changes(server.status).pipe(
    Stream.runForEach(status =>
      Effect.gen(function* () {
        if (status.state === 'ready' && status.generation > 1) {
          safeLogOperationalEvent('info', 'server.restarted', { count: status.generation })
          return
        }
        if (status.state !== 'respawning' && status.state !== 'unavailable') return
        const exit = Option.getOrUndefined(yield* server.lastExit)
        safeLogOperationalEvent(status.state === 'respawning' && !exit?.fatal ? 'warn' : 'error', 'server.lost', {
          code: logCodeFor(exit?.fatal ?? 'server-exit', 'server-exit'),
        })
        if (status.state === 'respawning' && !exit?.fatal) return
        fatal('Watchtower', serverFatalMessages[exit?.fatal ?? 'boot-failed'])
      }),
    ),
  )

/** The window URL each role must be showing to connect. */
function expectedRendererUrl(role: RpcWindowRole): string {
  const filename = { app: 'index.html', panel: 'orb-panel.html', beacon: 'orb.html' }[role]
  const rendererUrl = desktop.rendererUrl
  if (!rendererUrl) return pathToFileURL(join(__dirname, '../renderer', filename)).href
  return role === 'app' ? new URL(rendererUrl).href : new URL(filename, `${rendererUrl.replace(/\/$/, '')}/`).href
}

app.whenReady().then(async () => {
  if (!hasInstanceLock) return
  const dataDir = app.getPath('userData')
  try {
    // The server writes `operational.log` in the same folder; each process owns its file.
    await initOperationalLog({
      logDir: join(dataDir, 'logs'),
      isPackaged: app.isPackaged,
      fileName: 'operational-shell.log',
    })
  } catch {
    /* logging must never break boot */
  }
  // The window opens first and loads while the server starts; its connect request is held until `serve` below.
  rendererRpc = registerElectronRpc({
    ipcMain,
    resolveRole: ({ webContents, url }) => {
      const role = rendererRoles.get(webContents)
      if (!role) return undefined
      return new URL(url).href === expectedRendererUrl(role) ? role : undefined
    },
  })
  createWindow()
  const tokens = { app: generateToken(), panel: generateToken(), beacon: generateToken(), host: generateToken() }
  const runtime = makeDesktopRuntime({
    version: 1,
    dataDir,
    appPath: dependencyRoot(app.getAppPath(), app.isPackaged),
    appVersion: app.getVersion(),
    documentsDir: userDirectory('documents'),
    downloadsDir: userDirectory('downloads'),
    isPackaged: app.isPackaged,
    tokens,
  })
  desktopRuntime = runtime
  // Building the runtime launches the server and attaches the shell to it.
  const started = await runtime.runPromiseExit(
    Effect.all([ServerSupervisor, RendererRpcFibers, WorkspacePreviews, BackgroundShell]),
  )
  // A quit during startup closed the runtime.
  if (quitting) return
  if (Exit.isFailure(started)) {
    safeLogOperationalEvent('error', 'boot.error', {
      code: logCodeFor(Cause.squash(started.cause), 'server-start-failed'),
    })
    fatal('Watchtower', serverStartFailure(started.cause))
    return
  }
  const [server, fibers, previewService, shell] = started.value
  backgroundShell = shell
  if (mainWindow && !mainWindow.isDestroyed()) shell.attachMainWindow(mainWindow)
  else allWindowsClosed()
  runtime.runFork(watchServer(server))
  const previews = previewService.manager
  rendererRpc.serve({
    // Undefined while the server restarts: the window retries, and reaches the new port.
    serverEndpoint: role => {
      if (quitting) return undefined
      const serving = runtime.runSync(server.current)
      return Option.isSome(serving)
        ? { url: `ws://127.0.0.1:${serving.value.port}${SERVER_RPC_PATH}`, token: tokens[role] }
        : undefined
    },
    onConnection: (port, role, sender) => {
      const protocol = serverProtocolLayer(port)
      // RpcInstrumentation opens each request's span with its group and method, so the server's own span, which
      // would add a second record per request and only knows the method, stays off.
      const options = { disableTracing: true, disableFatalDefects: true } as const
      const provideHandlers = Effect.provide(Layer.mergeAll(shellHandlers(sender), protocol, RpcInstrumentationLive))
      const program = (() => {
        switch (role) {
          case 'app':
            return RpcServer.make(DesktopApplicationRpcGroup, options).pipe(
              Effect.provide(
                workspacePreviewHandlers(previews, sender, taskId =>
                  // A preview opened while the server restarts waits for the new one.
                  server.use(host => host['host:task:exists']({ taskId }), { whileRespawning: 'queue' }),
                ),
              ),
              Effect.provide(updatesHandlers),
              provideHandlers,
            )
          case 'panel':
            return RpcServer.make(DesktopPanelRpcGroup, options).pipe(provideHandlers)
          case 'beacon':
            return RpcServer.make(DesktopBeaconRpcGroup, options).pipe(provideHandlers)
        }
      })()
      const fiber = runtime.runSync(fibers.serve(program))
      return () => fiber.interruptUnsafe()
    },
  })
  safeLogOperationalEvent('info', 'shell.ready', {})
})

function allWindowsClosed(): void {
  // Living in the tray: with no window left (the orb disabled) the app keeps running until the user quits from the
  // tray. Without a background shell the app still starts; it asks again once the user's preference is loaded.
  if (!backgroundShell || backgroundShell.keepsRunning()) return
  if (process.platform !== 'darwin') app.quit()
}
app.on('window-all-closed', allWindowsClosed)

function showUpdateInstallError(): void {
  dialog.showErrorBox(
    'Watchtower update',
    'The update could not be installed. Download the latest release from https://github.com/Pasquale-Favella/watchtower/releases/latest and install it manually. Your local data is retained.',
  )
  app.exit(1)
}

// Wait for the server and the shell's own resources before allowing Electron to exit. Repeated quit requests during
// cleanup share this shutdown instead of closing early.
const quitCoordinator = createQuitCoordinator({
  markQuitting: () => {
    quitting = true
    backgroundShell?.markQuitting()
  },
  cleanup: async () => {
    quitting = true
    rendererRpc?.dispose()
    const runtime = desktopRuntime
    // Before the background shell exists nothing is served yet, and running an Effect would wait for the whole start.
    if (runtime && backgroundShell) {
      await runtime.runPromise(Effect.flatMap(WorkspacePreviews, previews => previews.dispose)).catch(() => {})
      await settleWithin(
        runtime.runPromise(Effect.flatMap(RendererRpcFibers, fibers => fibers.interruptAll)),
        RENDERER_RPC_DRAIN_MS,
      )
    }
    try {
      // Closing the runtime stops the server (ServerSupervisor): it drains, asks it to shut down and waits for the
      // process within the stop budget, then kills it.
      await runtime?.dispose()
      safeLogOperationalEvent('info', 'app.shutdown.phase', { label: 'server', outcome: 'success' })
    } catch (error) {
      safeLogOperationalEvent('error', 'app.shutdown', { outcome: 'failed', code: logCodeFor(error, 'server-stop') })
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
