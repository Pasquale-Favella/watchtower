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
  safeLogOperationalEvent,
} from '@watchtower/infrastructure/logging/operational-log'
import { RendererRpcFibers } from '@watchtower/infrastructure/rpc/rpc-fibers'
import { RpcInstrumentationLive } from '@watchtower/infrastructure/rpc/rpc-instrumentation'
import { createQuitCoordinator, settleWithin } from '@watchtower/infrastructure/runtime/quit-coordinator'
import {
  DesktopApplicationRpcGroup,
  DesktopBeaconRpcGroup,
  DesktopPanelRpcGroup,
} from '@watchtower/shared/rpc/application'
import { HostCapabilityError } from '@watchtower/shared/rpc/host'
import { serverProtocolLayer } from '@watchtower/shared/rpc/port-protocol'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as RpcServer from 'effect/rpc/RpcServer'
import * as Stream from 'effect/Stream'
import { app, BrowserWindow, dialog, ipcMain } from 'electron'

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
import { acquireBrowserMcp, BrowserToolError } from '@/platform/electron/main/preview/browser-mcp.js'
import { WorkspacePreviews, workspacePreviewWindow } from '@/platform/electron/main/preview/electron-preview.js'
import { registerElectronRpc, type RpcWindowRole } from '@/platform/electron/main/rpc/electron.js'
import { shellHandlers } from '@/platform/electron/main/rpc/shell-handlers.js'
import { updatesHandlers } from '@/platform/electron/main/rpc/updates-handlers.js'
import { workspacePreviewHandlers } from '@/platform/electron/main/rpc/workspace-preview-handlers.js'
import { hostCapabilityHandlers } from '@/platform/electron/main/server/host-capability-handlers.js'
import { connectServerHost, ServerHost, type ServerHostClient } from '@/platform/electron/main/server/server-host.js'
import { launchServer, type ServerProcess } from '@/platform/electron/main/server/server-process.js'
import { AutomaticUpdateChecks, updatesLayer } from '@/platform/electron/main/updates.js'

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
/** Tray + floating orb + hide-on-close (set once the app is ready). */
let backgroundShell: BackgroundShellHandle | null = null
let server: ServerProcess | undefined
let disposeRendererRpc: (() => void) | undefined
let quitting = false

/** The server's graceful shutdown: its own close budget plus headroom, inside the quit ceiling. */
const SERVER_STOP_MS = 12_000
/** Window connections get this long to unwind before the server closes under them. */
const RENDERER_RPC_DRAIN_MS = 1_500

// One Watchtower per profile: with the app living in the tray, launching it again must bring the existing window back
// rather than boot a second ledger owner. The e2e suite runs each launch on its own `--user-data-dir`, so its instances
// never contend for this lock.
const hasInstanceLock = app.requestSingleInstanceLock()
if (!hasInstanceLock) app.quit()
app.on('second-instance', () => backgroundShell?.showMainWindow())
// Renderers never open their own windows; external links go through the http(s)-only shell RPC.
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
})

// Development builds load the icon from the source tree; packaged builds carry it in the exe/dmg/AppImage, and
// build/ isn't shipped (files: out/**), so this resolves to no icon at runtime.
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
  mainWindow.on('ready-to-show', () => mainWindow.show())
  backgroundShell?.attachMainWindow(mainWindow)

  if (desktop.rendererUrl) {
    mainWindow.loadURL(desktop.rendererUrl)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return mainWindow
}

const generateToken = (): string => randomBytes(32).toString('base64url')

function userDirectory(name: 'documents' | 'downloads'): string {
  try {
    return app.getPath(name)
  } catch {
    return homedir()
  }
}

/** The shell's services: its windows' RPC fibers, the previews and their browser, the tray and the updater. */
function makeDesktopRuntime(serverPort: number, hostToken: string) {
  const dataDir = app.getPath('userData')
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
        ).pipe(Effect.mapError(error => new HostCapabilityError({ code: 'failed', message: error.message }))),
      )
    }),
  )

  const serverHostLayer = Layer.effect(
    ServerHost,
    Effect.gen(function* () {
      const browserSession = yield* BrowserSessions
      const connection = yield* connectServerHost(
        serverPort,
        hostToken,
        hostCapabilityHandlers({ browserSession }).pipe(Layer.provide(electronSecretCipherLayer())),
      )
      // The server went away on its own: the shell cannot work without it.
      yield* Effect.forkScoped(Effect.andThen(connection.closed, Effect.sync(onServerLost)))
      return connection.client
    }),
  ).pipe(Layer.provide(browserSessionLayer))

  const automaticChecksLayer = Layer.effect(
    AutomaticUpdateChecks,
    Effect.map(ServerHost, host =>
      AutomaticUpdateChecks.of({
        enabled: host['host:updates:automatic-checks']().pipe(Stream.catchCause(() => Stream.empty)),
      }),
    ),
  )

  const appUpdatesLayer = Layer.unwrap(
    Effect.gen(function* () {
      const host = yield* ServerHost
      const context = yield* Effect.context<never>()
      const runFork = Effect.runForkWith(context)
      return updatesLayer({
        currentVersion: app.getVersion(),
        source: acquireElectronUpdates({
          isPackaged: app.isPackaged,
          platform: process.platform,
          appPath: app.getAppPath(),
          executablePath: process.execPath,
          appImage: desktop.appImage,
          onInstallError: showUpdateInstallError,
        }),
        // The server carries the status to every window on its lifecycle stream.
        onChange: status => {
          runFork(Effect.ignore(host['host:updates:publish']({ status })))
        },
        requestInstall: install => quitCoordinator.requestInstall(install),
      })
    }),
  ).pipe(Layer.provide(Layer.merge(automaticChecksLayer, NodeFileSystem.layer)))

  const backgroundLayer = Layer.unwrap(
    Effect.map(ServerHost, host => {
      const context = Context.empty()
      const runFork = Effect.runForkWith(context)
      return backgroundShellLayer({
        onRendererWindow: (window, role) => rendererRoles.set(window.webContents, role),
        preloadPath: join(__dirname, '../preload/index.js'),
        rendererUrl: desktop.rendererUrl,
        rendererDir: join(__dirname, '../renderer'),
        iconPath: app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, '../../build/icon.png'),
        createMainWindow: createWindow,
        requestScan: () => {
          runFork(Effect.ignore(host['scan:start']({})))
        },
      })
    }),
  )

  return ManagedRuntime.make(
    Layer.mergeAll(appUpdatesLayer, backgroundLayer, RendererRpcFibers.layer).pipe(
      Layer.provideMerge(serverHostLayer),
      Layer.provideMerge(WorkspacePreviews.layer),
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

function onServerLost(): void {
  if (quitting) return
  safeLogOperationalEvent('error', 'server.lost', { code: logCodeFor(server?.fatal() ?? 'server-exit', 'server-exit') })
  fatal(
    'Watchtower',
    `The local data layer failed and the app cannot continue.${server?.fatal() ? `\n\n${server.fatal()}` : ''}`,
  )
}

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
  const tokens = { app: generateToken(), panel: generateToken(), beacon: generateToken(), host: generateToken() }
  try {
    server = await launchServer({
      entry: desktop.serverEntry ?? join(__dirname, '../server/bin.js'),
      execPath: process.execPath,
      bootstrap: {
        version: 1,
        dataDir,
        appPath: dependencyRoot(app.getAppPath(), app.isPackaged),
        appVersion: app.getVersion(),
        documentsDir: userDirectory('documents'),
        downloadsDir: userDirectory('downloads'),
        isPackaged: app.isPackaged,
        tokens,
      },
      ...(app.isPackaged ? {} : { onLog: chunk => process.stderr.write(chunk) }),
    })
  } catch (error) {
    safeLogOperationalEvent('error', 'boot.error', { code: logCodeFor(error, 'server-start-failed') })
    fatal(
      'Watchtower',
      `The local data layer failed to start and the app cannot continue.\n\n${error instanceof Error ? error.message : String(error)}`,
    )
    return
  }
  const runningServer = server
  void runningServer.exited.then(() => onServerLost())

  const runtime = makeDesktopRuntime(runningServer.port, tokens.host)
  desktopRuntime = runtime
  let fibers: RendererRpcFibers['Service']
  let host: ServerHostClient
  try {
    fibers = await runtime.runPromise(RendererRpcFibers)
    host = await runtime.runPromise(ServerHost)
  } catch (error) {
    safeLogOperationalEvent('error', 'boot.error', { code: logCodeFor(error, 'server-attach-failed') })
    fatal('Watchtower', 'The app could not connect to its local data layer.')
    return
  }
  const previews = (await runtime.runPromise(WorkspacePreviews)).manager
  const serverUrl = `ws://127.0.0.1:${runningServer.port}/rpc`
  disposeRendererRpc = registerElectronRpc({
    ipcMain,
    resolveRole: ({ webContents, url }) => {
      const role = rendererRoles.get(webContents)
      if (!role) return undefined
      return new URL(url).href === expectedRendererUrl(role) ? role : undefined
    },
    serverEndpoint: role => (quitting ? undefined : { url: serverUrl, token: tokens[role] }),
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
                workspacePreviewHandlers(previews, sender, taskId => host['host:task:exists']({ taskId })),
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
  backgroundShell = await runtime.runPromise(BackgroundShell)
  safeLogOperationalEvent('info', 'shell.ready', {})
  createWindow()

  // macOS dock click: bring the (possibly hidden) window back.
  app.on('activate', () => backgroundShell?.showMainWindow())
})

app.on('window-all-closed', () => {
  // Living in the tray: with no window left (the orb disabled) the app keeps running until the user quits from the
  // tray.
  if (backgroundShell?.keepsRunning()) return
  if (process.platform !== 'darwin') app.quit()
})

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
    disposeRendererRpc?.()
    const runtime = desktopRuntime
    if (runtime) {
      await runtime.runPromise(Effect.flatMap(WorkspacePreviews, previews => previews.dispose)).catch(() => {})
      await settleWithin(
        runtime.runPromise(Effect.flatMap(RendererRpcFibers, fibers => fibers.interruptAll)),
        RENDERER_RPC_DRAIN_MS,
      )
      // The server drains its sessions, workers and agents; the end of its stdin is the backstop.
      await settleWithin(
        runtime.runPromise(Effect.flatMap(ServerHost, host => Effect.ignore(host['host:shutdown']()))),
        1_000,
      )
    }
    try {
      await server?.stop(SERVER_STOP_MS)
      safeLogOperationalEvent('info', 'app.shutdown.phase', { label: 'server', outcome: 'success' })
    } catch (error) {
      safeLogOperationalEvent('error', 'app.shutdown', { outcome: 'failed', code: logCodeFor(error, 'server-stop') })
    } finally {
      await runtime?.dispose().catch(() => {})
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
