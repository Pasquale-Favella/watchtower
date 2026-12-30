import { logCodeFor, safeLogOperationalEvent } from '@watchtower/infrastructure/logging/operational-log'
import { acceleratorFor, SHORTCUTS } from '@watchtower/shared/lib/shortcuts'
import { type OrbCommand, type ShellEvent, ShellRpcError } from '@watchtower/shared/rpc/shell'
import { type Section } from '@watchtower/shared/schemas/navigation'
import { type OrbPlacement } from '@watchtower/shared/schemas/orb'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FiberMap from 'effect/FiberMap'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import {
  app,
  BrowserWindow,
  type BrowserWindowConstructorOptions,
  type Event as ElectronEvent,
  globalShortcut,
  Menu,
  nativeImage,
  screen,
  Tray,
} from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'

import { clampToWorkArea, defaultOrbPosition, orbBounds, panelLayout } from '@/platform/electron/main/orb-geometry.js'
import {
  containsPoint,
  createHeldRequest,
  createPeekGate,
  offsetAnchor,
  type Point,
} from '@/platform/electron/main/orb-policy.js'
import {
  DEFAULT_SHELL_PREFERENCES,
  loadShellPreferences,
  saveShellPreferences,
} from '@/platform/electron/main/shell-preferences.js'

/**
 * The orb and its panel are separate windows so the orb never resizes, which would make it jump. The panel is
 * created hidden with the orb so its data is loaded before it first opens.
 * Every decision to open or fold the panel is made here; the pages only ask and render.
 */

/** How long a revealed panel may wait, transparent, for its page to report a
 * painted frame before it is made opaque regardless. */
const REVEAL_FALLBACK_MS = 200
/** How long a window may take to become ready before it is shown anyway. */
const READY_FALLBACK_MS = 2_000
/** How long an open may wait for the orb to reach the screen before it is dropped as stale. */
const HELD_OPEN_TTL_MS = 3_000
/** A peek folds itself after this long — unless the pointer rests on the
 * panel, in which case it re-checks every `PEEK_RECHECK_MS`. */
const PEEK_MS = 6_000
const PEEK_RECHECK_MS = 1_000
/** Hidden orb windows cost two renderers, but a quick return to the desktop should find them ready. */
export const SURFACE_LINGER_MS = 60_000

const SUMMON_ACCELERATOR = (() => {
  const def = SHORTCUTS.find(entry => entry.action === 'summonOrb' && entry.scope === 'global')
  return def ? acceleratorFor(def.hotkey) : null
})()

/** `open` is the user's own request (focused), `peek` is the first-close note (inactive, folds on its own). */
type PanelMode = 'open' | 'peek'

export interface BackgroundShellOptions {
  onRendererWindow?: (window: BrowserWindow, role: 'beacon' | 'panel') => void
  preloadPath: string
  /** electron-vite's dev server URL; undefined in a built app. */
  rendererUrl: string | undefined
  rendererDir: string
  /** When null, the executable's own icon is used. */
  iconPath: string | null
  createMainWindow: () => BrowserWindow
  requestScan: () => void
}

export interface BackgroundShellHandle {
  attachMainWindow: (win: BrowserWindow) => void
  showMainWindow: (destination?: ShellEvent) => void
  /** Called from `before-quit`: from then on, closing a window really closes it. */
  markQuitting: () => void
  keepsRunning: () => boolean
  placement: (sender: Electron.WebContents) => OrbPlacement | null
  command: (sender: Electron.WebContents, command: OrbCommand) => OrbPlacement | null
  events: (sender: Electron.WebContents) => Stream.Stream<ShellEvent, ShellRpcError>
}

export class BackgroundShell extends Context.Service<BackgroundShell, BackgroundShellHandle>()(
  'watchtower/main/BackgroundShell',
) {}

class ShellTrayError extends Schema.TaggedError<ShellTrayError>()('ShellTrayError', { code: Schema.String }) {}

const trayIcon = Effect.fn('BackgroundShell.trayIcon')(function* (iconPath: string | null) {
  let image = iconPath && existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty()
  if (image.isEmpty()) {
    image = yield* Effect.tryPromise({
      try: () => app.getFileIcon(process.execPath, { size: 'small' }),
      catch: cause => new ShellTrayError({ code: logCodeFor(cause, 'icon-failed') }),
    }).pipe(Effect.orElseSucceed(() => nativeImage.createEmpty()))
  }
  const size = process.platform === 'darwin' ? 18 : 16
  return image.isEmpty() ? image : image.resize({ width: size, height: size, quality: 'best' })
})

function live(win: BrowserWindow | null): BrowserWindow | null {
  return win && !win.isDestroyed() ? win : null
}

const createBackgroundShell = Effect.fn('BackgroundShell.acquire')(function* (options: BackgroundShellOptions) {
  const tasks = yield* FiberMap.make<string, unknown, never>()
  // Lets native callbacks start fibers in this layer's context and scope.
  const runTask = yield* FiberMap.runtime(tasks)<never>()
  const clock = yield* Clock.Clock
  const cancel = (key: string): void => {
    runTask(key, Effect.void)
  }
  const prefsFile = join(app.getPath('userData'), 'shell-preferences.json')
  const prefs = yield* loadShellPreferences(prefsFile).pipe(
    Effect.catchTag('ShellPreferencesError', error =>
      Effect.sync(() => {
        if (error.code !== 'ENOENT')
          safeLogOperationalEvent('warn', 'shell.preferences-unavailable', { code: error.code })
        return { ...DEFAULT_SHELL_PREFERENCES }
      }),
    ),
  )
  const savePreferences = (): void => {
    runTask(
      'preferences',
      saveShellPreferences(prefsFile, prefs).pipe(
        Effect.catchTag('ShellPreferencesError', error =>
          Effect.sync(() => {
            safeLogOperationalEvent('warn', 'shell.preferences-unavailable', { code: error.code })
          }),
        ),
      ),
    )
  }
  let mainWindow: BrowserWindow | null = null
  let orbWindow: BrowserWindow | null = null
  let panelWindow: BrowserWindow | null = null
  let tray: Tray | null = null
  let quitting = false
  let anchor: Point = clampToWorkArea(prefs.orbPosition ?? defaultOrbPosition())
  let expanded = false
  /** The panel is open as the first-close peek, until the user interacts with it. */
  let peeking = false
  let dragOrigin: Point | null = null
  /** Once per session, after both the close and the panel's data have happened. */
  const peekGate = createPeekGate()
  /** An open asked for while the orb is still on its way to the screen: applied when the orb shows, unless stale. */
  const heldOpen = createHeldRequest<PanelMode>(HELD_OPEN_TTL_MS, () => clock.currentTimeMillisUnsafe())
  /** Keeps the orb hidden during boot, before the main window has been on screen once. */
  let mainWindowShown = false
  let awaySince: number | null = null
  /** Asked of a main window that could not hear it yet. */
  let heldDestination: ShellEvent | null = null
  /** The panel is shown but still transparent (see revealPanel). */
  let revealing = false
  const eventListeners = new Set<{ sender: Electron.WebContents; receive: (event: ShellEvent) => void }>()

  function showWhenReady(win: BrowserWindow, key: string, show: () => void): void {
    cancel(key)
    if (quitting || win.isDestroyed()) return
    if (!win.webContents.isLoading()) {
      show()
      return
    }
    const ready = Effect.callback<undefined>(resume => {
      const onReady = (): void => resume(Effect.succeed(undefined))
      const onClosed = (): void => resume(Effect.interrupt)
      win.once('ready-to-show', onReady)
      win.once('closed', onClosed)
      return Effect.sync(() => {
        win.removeListener('ready-to-show', onReady)
        win.removeListener('closed', onClosed)
      })
    })
    runTask(
      key,
      Effect.raceFirst(ready, Effect.sleep(READY_FALLBACK_MS)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (!quitting && !win.isDestroyed()) show()
          }),
        ),
      ),
    )
  }

  function mainWindowAway(): boolean {
    return !mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible() || mainWindow.isMinimized()
  }

  function orbWanted(): boolean {
    return prefs.orbEnabled && !quitting && mainWindowShown && mainWindowAway()
  }

  function isOrbSurface(sender: Electron.WebContents): boolean {
    return sender === live(orbWindow)?.webContents || sender === live(panelWindow)?.webContents
  }

  /** Only the orb window itself drags. */
  function isOrbSender(sender: Electron.WebContents): boolean {
    return sender === live(orbWindow)?.webContents
  }

  function isPanelSender(sender: Electron.WebContents): boolean {
    return sender === live(panelWindow)?.webContents
  }

  function currentPlacement(): OrbPlacement {
    return panelLayout(anchor, expanded, peeking, awaySince).placement
  }

  function broadcastPlacement(): OrbPlacement {
    const placement = currentPlacement()
    for (const listener of eventListeners)
      if (isOrbSurface(listener.sender)) listener.receive({ _tag: 'Placement', placement })
    return placement
  }

  function clearPeekTimer(): void {
    cancel('peek')
  }

  /** Must not fold the panel under a pointer resting on it. */
  function schedulePeekFold(delayMs: number): void {
    clearPeekTimer()
    runTask(
      'peek',
      Effect.sleep(delayMs).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (!peeking) return
            const panel = live(panelWindow)
            if (panel && containsPoint(panel.getBounds(), screen.getCursorScreenPoint())) {
              schedulePeekFold(PEEK_RECHECK_MS)
              return
            }
            applyPanel(false)
          }),
        ),
      ),
    )
  }

  function finishReveal(): void {
    cancel('reveal')
    if (!revealing) return
    revealing = false
    const panel = live(panelWindow)
    if (quitting || !expanded || !panel?.isVisible()) return
    panel.setOpacity(1)
    if (peeking) {
      peekGate.shown()
      schedulePeekFold(PEEK_MS)
    }
  }

  /**
   * A hidden transparent window reappears with its stale surface for a frame, as if the panel opened twice. So it is
   * shown fully transparent and made opaque when its page reports a painted frame, or after a fallback so it never
   * stays invisible. `setOpacity` is a no-op on Linux.
   */
  function revealPanel(panel: BrowserWindow, focus: boolean): void {
    panel.setOpacity(0)
    showWhenReady(panel, 'panel-ready', () => {
      // The panel may have been folded, or the app may be quitting, while the page got ready.
      if (!expanded || quitting || panel.isDestroyed()) return
      if (focus) {
        panel.show()
        panel.focus()
      } else {
        panel.showInactive()
      }
      revealing = true
      runTask('reveal', Effect.sleep(REVEAL_FALLBACK_MS).pipe(Effect.andThen(Effect.sync(finishReveal))))
    })
  }

  function applyPanel(open: false): OrbPlacement
  function applyPanel(open: true, mode: PanelMode): OrbPlacement
  function applyPanel(open: boolean, mode: PanelMode = 'open'): OrbPlacement {
    const panel = live(panelWindow)
    const wasOpen = expanded
    expanded = open && !!panel
    // A peek stays a peek only while nothing else asks for the panel.
    peeking = expanded && mode === 'peek' && (!wasOpen || peeking)
    clearPeekTimer()
    if (panel && expanded) {
      panel.setBounds(panelLayout(anchor, true).bounds)
      if (!panel.isVisible()) revealPanel(panel, mode === 'open')
      else {
        if (peeking && !revealing) {
          peekGate.shown()
          schedulePeekFold(PEEK_MS)
        }
        if (mode === 'open') panel.focus()
      }
    } else {
      heldOpen.clear()
      cancel('panel-ready')
      cancel('reveal')
      revealing = false
      if (panel?.isVisible()) panel.hide()
    }
    return broadcastPlacement()
  }

  /** An open that arrives while the orb is still on its way is held and applied when it shows. */
  function openPanel(mode: PanelMode): OrbPlacement {
    if (!orbWanted()) return currentPlacement()
    if (!live(orbWindow)?.isVisible()) {
      if (orbWanted()) heldOpen.hold(mode)
      return currentPlacement()
    }
    return applyPanel(true, mode)
  }

  function surfaceWindow(page: 'orb.html' | 'orb-panel.html', extra: BrowserWindowConstructorOptions): BrowserWindow {
    const win = new BrowserWindow({
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      // The pages draw their own shadows inside the window.
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      title: 'Watchtower',
      ...extra,
      webPreferences: {
        preload: options.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        ...extra.webPreferences,
      },
    })
    win.setAlwaysOnTop(true, 'floating')
    // macOS: follow the user across Spaces and over full-screen apps.
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    options.onRendererWindow?.(win, page === 'orb.html' ? 'beacon' : 'panel')
    if (options.rendererUrl) void win.loadURL(`${options.rendererUrl}/${page}`)
    else void win.loadFile(join(options.rendererDir, page))
    return win
  }

  /** Creates both windows together, so the panel's data is loaded by the time it is first opened. */
  function ensureSurfaces(): BrowserWindow {
    const existing = live(orbWindow)
    if (existing) return existing
    const orb = surfaceWindow('orb.html', orbBounds(anchor))
    orb.on('closed', () => {
      if (orbWindow === orb) orbWindow = null
    })
    orbWindow = orb

    const panel = surfaceWindow('orb-panel.html', {
      ...panelLayout(anchor, false).bounds,
      // Keep rendering while hidden, so it opens on a painted, current frame.
      webPreferences: { backgroundThrottling: false },
    })
    // Clicking elsewhere folds the panel, except a press on the orb: the orb decides there, or the same click would
    // fold and reopen it. Decided by the cursor position, not by which window took focus, so there is no timing to
    // race.
    panel.on('blur', () => {
      const orbRect = live(orbWindow)?.getBounds()
      if (!expanded || (orbRect && containsPoint(orbRect, screen.getCursorScreenPoint()))) return
      applyPanel(false)
    })
    // Interacting with a peek makes it an ordinary open: no more self-fold.
    panel.on('focus', () => {
      if (!peeking) return
      peeking = false
      clearPeekTimer()
      broadcastPlacement()
    })
    panel.on('closed', () => {
      if (panelWindow === panel) panelWindow = null
    })
    panelWindow = panel
    return orb
  }

  function scheduleSurfaceRelease(): void {
    if (!live(orbWindow) && !live(panelWindow)) return
    runTask(
      'release',
      Effect.sleep(SURFACE_LINGER_MS).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (quitting || orbWanted()) return
            dragOrigin = null
            peekGate.dataReleased()
            live(panelWindow)?.destroy()
            live(orbWindow)?.destroy()
          }),
        ),
      ),
    )
  }

  /**
   * Window events arrive in bursts (show then restore, minimize then hide) and `isVisible()` can be wrong
   * mid-transition, so settle before deciding.
   */
  function scheduleOrbVisibility(): void {
    if (quitting) return
    runTask('visibility', Effect.sleep(150).pipe(Effect.andThen(Effect.sync(updateOrbVisibility))))
  }

  function updateOrbVisibility(): void {
    // Hiding the orb does not bring the user back.
    const away = mainWindowShown && mainWindowAway()
    if (away !== (awaySince !== null)) {
      awaySince = away ? clock.currentTimeMillisUnsafe() : null
      broadcastPlacement()
    }
    if (orbWanted()) {
      cancel('release')
      const orb = ensureSurfaces()
      if (orb.isVisible()) {
        if (peekGate.pending() && !expanded) openPanel('peek')
        return
      }
      orb.setBounds(orbBounds(anchor))
      showWhenReady(orb, 'orb-ready', () => {
        if (!orbWanted()) return
        orb.showInactive()
        // An open that arrived while the orb was on its way, if still fresh.
        const mode = heldOpen.take()
        if (mode) applyPanel(true, mode)
        else if (peekGate.pending()) applyPanel(true, 'peek')
      })
    } else {
      heldOpen.clear()
      cancel('orb-ready')
      scheduleSurfaceRelease()
      if (!live(orbWindow)?.isVisible()) return
      if (expanded) applyPanel(false)
      live(orbWindow)?.hide()
    }
  }

  /** The window is hidden, never destroyed, while the app runs: recreating it is a crash fallback. */
  function showMainWindow(destination?: ShellEvent): void {
    if (quitting) return
    heldDestination = destination ?? null
    if (!mainWindow || mainWindow.isDestroyed()) {
      options.createMainWindow()
      return
    }
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    if (!destination) return
    for (const listener of eventListeners)
      if (listener.sender === mainWindow.webContents) {
        listener.receive(destination)
        heldDestination = null
      }
  }

  function setOrbEnabled(enabled: boolean): void {
    prefs.orbEnabled = enabled
    savePreferences()
    rebuildTrayMenu()
    updateOrbVisibility()
  }

  /**
   * With the panel already open, a second press opens the full app. Summoning a hidden orb turns "Show floating orb"
   * back on. The open does not wait for the panel's data.
   */
  function summon(): void {
    if (!mainWindowAway()) {
      showMainWindow()
      return
    }
    if (expanded) {
      applyPanel(false)
      showMainWindow()
      return
    }
    mainWindowShown = true
    if (!prefs.orbEnabled) setOrbEnabled(true)
    else updateOrbVisibility()
    openPanel('open')
  }

  function registerSummonShortcut(): void {
    if (!SUMMON_ACCELERATOR) return
    // Another app may own the combination. The tray still works, so a refusal is never fatal.
    if (!globalShortcut.register(SUMMON_ACCELERATOR, summon)) {
      safeLogOperationalEvent('warn', 'shell.shortcut-unavailable', { accelerator: SUMMON_ACCELERATOR })
    }
  }

  function rebuildTrayMenu(): void {
    if (!tray) return
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open Watchtower', click: () => showMainWindow() },
        {
          label: 'Summon orb',
          // Display only: the shortcut is registered globally, not per menu.
          ...(SUMMON_ACCELERATOR ? { accelerator: SUMMON_ACCELERATOR, registerAccelerator: false } : {}),
          click: () => summon(),
        },
        { label: 'Scan now', click: () => options.requestScan() },
        { type: 'separator' },
        {
          label: 'Show floating orb',
          type: 'checkbox',
          checked: prefs.orbEnabled,
          click: item => setOrbEnabled(item.checked),
        },
        {
          label: 'Keep running when closed',
          type: 'checkbox',
          checked: prefs.runInBackground,
          click: item => {
            prefs.runInBackground = item.checked
            savePreferences()
          },
        },
        { type: 'separator' },
        { label: 'Quit Watchtower', click: () => app.quit() },
      ]),
    )
  }

  const createTray = Effect.gen(function* () {
    const icon = yield* trayIcon(options.iconPath)
    const acquired = yield* Effect.acquireRelease(
      Effect.try({
        try: () => new Tray(icon),
        catch: cause => new ShellTrayError({ code: logCodeFor(cause, 'tray-failed') }),
      }),
      resource =>
        Effect.sync(() => {
          if (tray === resource) tray = null
          resource.destroy()
        }),
    )
    tray = acquired
    acquired.setToolTip('Watchtower')
    // macOS opens the context menu on click, as menu-bar items do; elsewhere the menu stays on right click.
    if (process.platform !== 'darwin') acquired.on('click', () => showMainWindow())
    rebuildTrayMenu()
    return yield* Effect.never
  }).pipe(
    Effect.scoped,
    Effect.catchTag('ShellTrayError', error =>
      Effect.sync(() => {
        safeLogOperationalEvent('warn', 'shell.tray-unavailable', { code: error.code })
      }),
    ),
  )

  function command(sender: Electron.WebContents, input: OrbCommand): OrbPlacement | null {
    if (quitting) throw new ShellRpcError({ code: 'unavailable', message: 'Shell unavailable' })
    const dragging = input._tag === 'DragStart' || input._tag === 'DragMove' || input._tag === 'DragEnd'
    const panelOnly = input._tag === 'PanelPainted' || input._tag === 'PanelDataReady'
    if (!isOrbSurface(sender) || (dragging && !isOrbSender(sender)) || (panelOnly && !isPanelSender(sender)))
      throw new ShellRpcError({ code: 'unauthorized', message: 'Shell capability denied' })
    switch (input._tag) {
      case 'Panel':
        return input.request === 'fold' ? applyPanel(false) : openPanel('open')
      case 'PanelDataReady':
        if (peekGate.dataReady()) openPanel('peek')
        break
      case 'PanelPainted':
        if (revealing) finishReveal()
        break
      case 'DragStart':
        if (expanded) applyPanel(false)
        dragOrigin = { ...anchor }
        break
      case 'DragMove':
        if (dragOrigin) {
          anchor = offsetAnchor(dragOrigin, input.dx, input.dy)
          live(orbWindow)?.setBounds(orbBounds(anchor))
        }
        break
      case 'DragEnd':
        if (!dragOrigin) break
        dragOrigin = null
        anchor = clampToWorkArea(anchor)
        live(orbWindow)?.setBounds(orbBounds(anchor))
        broadcastPlacement()
        prefs.orbPosition = anchor
        savePreferences()
        break
      case 'OpenApp':
        if (expanded) applyPanel(false)
        showMainWindow(input.section && { _tag: 'Navigate', section: input.section })
        break
      case 'OpenChat':
        if (expanded) applyPanel(false)
        showMainWindow(input)
        break
      case 'Hide':
        setOrbEnabled(false)
        break
      case 'Quit':
        app.quit()
        break
    }
    return null
  }

  function events(sender: Electron.WebContents): Stream.Stream<ShellEvent, ShellRpcError> {
    return Stream.callback<ShellEvent, ShellRpcError>(
      queue =>
        Effect.acquireRelease(
          Effect.sync(() => {
            if (quitting || (!isOrbSurface(sender) && sender !== live(mainWindow)?.webContents)) {
              Queue.failCauseUnsafe(
                queue,
                Cause.fail(new ShellRpcError({ code: 'unauthorized', message: 'Shell capability denied' })),
              )
              return () => {}
            }
            const listener = {
              sender,
              receive: (event: ShellEvent) => {
                if (!Queue.offerUnsafe(queue, event))
                  Queue.failCauseUnsafe(
                    queue,
                    Cause.fail(new ShellRpcError({ code: 'lagged', message: 'Shell subscriber fell behind' })),
                  )
              },
            }
            eventListeners.add(listener)
            listener.receive({ _tag: 'Ready', placement: isOrbSurface(sender) ? currentPlacement() : null })
            if (heldDestination && sender === live(mainWindow)?.webContents) {
              listener.receive(heldDestination)
              heldDestination = null
            }
            return () => {
              eventListeners.delete(listener)
            }
          }),
          unsubscribe => Effect.sync(unsubscribe),
        ),
      { bufferSize: 256 },
    )
  }

  // Monitors come and go (laptop undocked): keep the orb on a live screen.
  const onDisplayRemoved = (): void => {
    if (quitting) return
    anchor = clampToWorkArea(anchor)
    live(orbWindow)?.setBounds(orbBounds(anchor))
    if (expanded) live(panelWindow)?.setBounds(panelLayout(anchor, true).bounds)
    broadcastPlacement()
  }

  function markQuitting(): void {
    if (quitting) return
    quitting = true
    heldOpen.clear()
    for (const key of ['peek', 'visibility', 'reveal', 'orb-ready', 'panel-ready', 'release', 'tray']) cancel(key)
    if (SUMMON_ACCELERATOR) globalShortcut.unregister(SUMMON_ACCELERATOR)
    live(panelWindow)?.hide()
    live(orbWindow)?.hide()
  }

  // Remove only this shell's subscriptions; other main-process IPC stays live until its own owner shuts down.
  const subscriptions: Array<() => void> = []
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      markQuitting()
      screen.removeListener('display-removed', onDisplayRemoved)
      for (const unsubscribe of subscriptions) unsubscribe()
      live(panelWindow)?.destroy()
      live(orbWindow)?.destroy()
    }),
  )
  registerSummonShortcut()
  screen.on('display-removed', onDisplayRemoved)
  runTask('tray', createTray)

  return BackgroundShell.of({
    attachMainWindow: win => {
      mainWindow = win
      const onClose = (event: ElectronEvent): void => {
        if (quitting) return
        event.preventDefault()
        if (!prefs.runInBackground) {
          app.quit()
          return
        }
        win.hide()
        // "Once" means once it can be seen: with the orb off, nothing is spent.
        if (prefs.orbEnabled && peekGate.closed()) openPanel('peek')
      }
      const onShow = (): void => {
        mainWindowShown = true
        scheduleOrbVisibility()
      }
      const onChange = (): void => scheduleOrbVisibility()
      const onClosed = (): void => {
        if (mainWindow === win) mainWindow = null
        scheduleOrbVisibility()
      }
      win.on('close', onClose)
      win.on('show', onShow)
      win.on('closed', onClosed)
      for (const change of ['hide', 'minimize', 'restore'] as const) win.on(change as 'hide', onChange)
      subscriptions.push(() => {
        win.removeListener('close', onClose)
        win.removeListener('show', onShow)
        win.removeListener('closed', onClosed)
        for (const change of ['hide', 'minimize', 'restore'] as const) win.removeListener(change as 'hide', onChange)
      })
      // The app's first window opens before this shell exists and may have been on screen already.
      if (win.isVisible() || win.isMinimized()) onShow()
    },
    showMainWindow,
    command,
    events,
    placement: sender => (isOrbSurface(sender) && !quitting ? currentPlacement() : null),
    markQuitting,
    keepsRunning: () => !quitting && prefs.runInBackground,
  })
})

export function backgroundShellLayer(options: BackgroundShellOptions): Layer.Layer<BackgroundShell> {
  return Layer.effect(BackgroundShell, createBackgroundShell(options))
}
