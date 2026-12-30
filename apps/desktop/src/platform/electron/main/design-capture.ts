import { HostCapabilityError, type HostDesignCapture } from '@watchtower/shared/rpc/host'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Pool from 'effect/Pool'
import { BrowserWindow, type NativeImage, type WebContents } from 'electron'

import { designCaptureScale } from './design-capture-scale.js'

const WINDOWS_MAX = 2
/** Short, because an open window keeps the app from ending after the user closed the last one. */
const IDLE = Duration.seconds(1)
const CAPTURE_TIMEOUT = Duration.seconds(10)
const JPEG_QUALITY = 80
/** The default of 60 makes each image wait longer for its frames. */
const FRAME_RATE = 240
/** Looks white, and tells a frame without the screen from a frame with it. */
const EMPTY = 254
/** After the screen shows, its embedded images may take another frame. */
const SETTLE_MS = 30
/** For a screen that is blank itself. */
const EMPTY_WAIT_MS = 500

const failed = () => new HostCapabilityError({ code: 'failed' })

const isScreenAddress = (value: string): boolean => {
  const url = URL.parse(value)
  return url?.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname.startsWith('/design/')
}

/** Shows the screen at its own size, scaled to the window. */
const wrapperOf = ({ url, width, height }: HostDesignCapture, scale: number): string =>
  `data:text/html,${encodeURIComponent(
    `<!doctype html><body style="margin:0;overflow:hidden;background:rgb(${EMPTY},${EMPTY},${EMPTY})"><iframe sandbox src="${url}" style="display:block;border:0;width:${width}px;height:${height}px;transform-origin:0 0;transform:scale(${scale})"></iframe>`,
  )}`

/** Screens hold HTML nobody reviewed: the page gets no script and may not leave its address. */
const openWindow = async (): Promise<BrowserWindow> => {
  const window = new BrowserWindow({
    show: false,
    // Windows are otherwise at least as wide as their frame needs.
    frame: false,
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
    window.webContents.on('will-frame-navigate', event => {
      if (event.isMainFrame || !isScreenAddress(event.url)) event.preventDefault()
    })
    window.webContents.setFrameRate(FRAME_RATE)
    await window.loadURL('about:blank')
    return window
  } catch (error) {
    window.destroy()
    throw error
  }
}

const showsScreen = (image: NativeImage): boolean =>
  image.toBitmap().some((value, index) => index % 4 !== 3 && value !== EMPTY)

/** A frame of the screen soon after it shows, or of the empty page when nothing ever does. */
const nextImage = (page: WebContents): Promise<NativeImage> =>
  new Promise(resolve => {
    let shown = false
    let last: NativeImage | undefined
    let timer: NodeJS.Timeout | undefined
    const wait = (ms: number) => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (!last) return
        page.off('paint', onPaint)
        resolve(last)
      }, ms)
    }
    const onPaint = (_event: unknown, _dirty: unknown, image: NativeImage) => {
      last = image
      // The wait is not started again, because an animated screen never stops painting.
      if (shown || !showsScreen(image)) return
      shown = true
      wait(SETTLE_MS)
    }
    page.on('paint', onPaint)
    wait(EMPTY_WAIT_MS)
    page.invalidate()
  })

/**
 * Takes the frames the window paints. Chromium's own screenshot command ends the whole app when the page's process
 * dies while it runs.
 */
async function capture(window: BrowserWindow, request: HostDesignCapture): Promise<string> {
  if (window.isDestroyed() || window.webContents.isCrashed()) throw new Error('The window is gone')
  const page = window.webContents
  const scale = designCaptureScale(request)
  // The load succeeds for an error page too.
  let status = 0
  const onNavigate = (_event: unknown, url: string, code: number) => {
    if (url === request.url) status = code
  }
  page.on('did-frame-navigate', onNavigate)
  let onGone = () => {}
  const gone = new Promise<never>((_resolve, reject) => {
    onGone = () => reject(new Error('The page ended'))
  })
  page.once('render-process-gone', onGone)
  try {
    window.setContentSize(Math.round(request.width * scale), Math.round(request.height * scale))
    await Promise.race([page.loadURL(wrapperOf(request, scale)), gone])
    if (status !== 200) throw new Error(`The screen answered ${status}`)
    const image = await Promise.race([nextImage(page), gone])
    return image.toJPEG(JPEG_QUALITY).toString('base64')
  } finally {
    if (!window.isDestroyed()) {
      page.off('did-frame-navigate', onNavigate)
      page.off('render-process-gone', onGone)
    }
  }
}

/** Draws screens in hidden windows, which close when nothing asks for a while. */
export const makeDesignCapture = Effect.gen(function* () {
  const captureWindows = new WeakSet<BrowserWindow>()
  const windows = yield* Pool.makeWithTTL({
    acquire: Effect.acquireRelease(Effect.tryPromise({ try: openWindow, catch: failed }), window =>
      // Destroying a window while Electron reports that its process ended can end the whole app.
      Effect.sync(() => {
        setImmediate(() => {
          if (!window.isDestroyed()) window.destroy()
        })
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
