import { HostCapabilityError, type HostDesignCapture } from '@watchtower/shared/rpc/host'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Pool from 'effect/Pool'
import { BrowserWindow } from 'electron'

import { designCaptureScale } from './design-capture-scale.js'

const WINDOWS_MAX = 2
/** Short, because an open window keeps the app from ending after the user closed the last one. */
const IDLE = Duration.seconds(1)
const CAPTURE_TIMEOUT = Duration.seconds(10)
const WEBP_QUALITY = 80
/** A capture waits for painted frames, so the default rate of 60 makes it slower. */
const FRAME_RATE = 240

const failed = () => new HostCapabilityError({ code: 'failed' })

/** Screens hold HTML nobody reviewed: the page gets no script and may not leave its address. */
const openWindow = async (): Promise<BrowserWindow> => {
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      // A hidden window paints only when it renders offscreen.
      offscreen: true,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      partition: 'design-capture',
    },
  })
  try {
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-frame-navigate', event => event.preventDefault())
    window.webContents.on('render-process-gone', () => window.destroy())
    // Overriding the metrics of a page that never loaded crashes the renderer.
    await window.loadURL('about:blank')
    window.webContents.setFrameRate(FRAME_RATE)
    window.webContents.debugger.attach('1.3')
    return window
  } catch (error) {
    window.destroy()
    throw error
  }
}

const isScreenAddress = (value: string): boolean => {
  const url = URL.parse(value)
  return url?.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname.startsWith('/design/')
}

async function capture(window: BrowserWindow, request: HostDesignCapture): Promise<string> {
  // Sending a command to a page whose process is gone ends the whole app.
  if (window.isDestroyed() || window.webContents.isCrashed()) throw new Error('The window is gone')
  const page = window.webContents
  // The load succeeds for an error page too.
  let status = 0
  const onNavigate = (_event: unknown, _url: string, code: number) => {
    status = code
  }
  page.on('did-navigate', onNavigate)
  try {
    await page.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
      width: request.width,
      height: request.height,
      deviceScaleFactor: designCaptureScale(request),
      mobile: false,
    })
    await page.loadURL(request.url)
    if (status !== 200) throw new Error(`The screen answered ${status}`)
    const shot = (await page.debugger.sendCommand('Page.captureScreenshot', {
      format: 'webp',
      quality: WEBP_QUALITY,
    })) as { readonly data: string }
    return shot.data
  } finally {
    if (!window.isDestroyed()) page.off('did-navigate', onNavigate)
  }
}

/** Draws screens in hidden windows, which close when nothing asks for a while. */
export const makeDesignCapture = Effect.gen(function* () {
  const captureWindows = new WeakSet<BrowserWindow>()
  const windows = yield* Pool.makeWithTTL({
    acquire: Effect.acquireRelease(Effect.tryPromise({ try: openWindow, catch: failed }), window =>
      Effect.sync(() => {
        if (!window.isDestroyed()) window.destroy()
      }),
    ).pipe(Effect.tap(window => Effect.sync(() => captureWindows.add(window)))),
    min: 0,
    max: WINDOWS_MAX,
    timeToLive: IDLE,
    timeToLiveStrategy: 'usage',
  })

  return Effect.fn('DesignCapture.capture')(
    function* (request: HostDesignCapture) {
      if (!isScreenAddress(request.url)) return yield* failed()
      // Drawing must not keep the app running after the user closed its windows.
      if (BrowserWindow.getAllWindows().every(window => captureWindows.has(window)))
        return yield* new HostCapabilityError({ code: 'unavailable' })
      const window = yield* Pool.get(windows)
      return yield* Effect.tryPromise({ try: () => capture(window, request), catch: failed }).pipe(
        Effect.timeoutOrElse({ duration: CAPTURE_TIMEOUT, orElse: () => Effect.fail(failed()) }),
        Effect.tapError(() => Pool.invalidate(windows, window)),
      )
    },
    Effect.scoped,
    // Now and then a capture fails for no fault of the screen; a new window draws it.
    Effect.retry({ times: 1, while: error => error.code === 'failed' }),
  )
})
