import { HostCapabilityError, type HostDesignCapture } from '@watchtower/shared/rpc/host'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Pool from 'effect/Pool'
import { BrowserWindow, type NativeImage, type Size, type WebContents } from 'electron'

import { designCaptureScale } from './design-capture-scale.js'

const WINDOWS_MAX = 2
/** Short, because an open window keeps the app from ending after the user closed the last one. */
const IDLE = Duration.seconds(1)
const CAPTURE_TIMEOUT = Duration.seconds(10)
const JPEG_QUALITY = 80
/** The default of 60 makes each image wait longer for its frames. */
const FRAME_RATE = 240
/** A screen that has stopped painting for this long is taken as complete. */
const QUIET_MS = 50
/** An animated screen never stops. */
const SETTLE_MAX_MS = 1000
/** After this long without content the screen counts as blank. */
const EMPTY_WAIT_MS = 1500
/** The rows under the screen: a mark that names the capture, and the background of the page. */
const MARK_ROWS = 2
const MARKS = [0, 128] as const

interface CaptureWindow {
  readonly window: BrowserWindow
  /** The only address its frame may show. */
  url: string | null
  /** Changes with each capture, because frames of the previous page still arrive after a load. */
  mark: 0 | 1
}

const failed = () => new HostCapabilityError({ code: 'failed' })
const blank = () => new HostCapabilityError({ code: 'blank' })

const isScreenAddress = (value: string): boolean => {
  const url = URL.parse(value)
  return url?.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname.startsWith('/design/')
}

/** Shows the screen at its own size, scaled to the image, above the rows that tell which frame is which. */
const wrapperOf = ({ url, width, height }: HostDesignCapture, image: Size, scale: number, mark: number): string =>
  `data:text/html,${encodeURIComponent(
    `<!doctype html><body style="margin:0;overflow:hidden;background:rgb(254,254,254)"><div style="height:${image.height}px;overflow:hidden"><iframe sandbox scrolling="no" src="${url}" style="display:block;border:0;width:${width}px;height:${height}px;transform-origin:0 0;transform:scale(${scale})"></iframe></div><div style="height:1px;background:rgb(${mark},${mark},${mark})"></div>`,
  )}`

/** Screens hold HTML nobody reviewed: the page gets no script and may not leave its address. */
const openWindow = async (): Promise<CaptureWindow> => {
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
  const opened: CaptureWindow = { window, url: null, mark: 0 }
  try {
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-frame-navigate', event => {
      if (event.isMainFrame || event.url !== opened.url) event.preventDefault()
    })
    window.webContents.setFrameRate(FRAME_RATE)
    await window.loadURL('about:blank')
    return opened
  } catch (error) {
    window.destroy()
    throw error
  }
}

/** Null for a frame that is not of this capture. */
function readFrame(image: NativeImage, { width, height }: Size, mark: number): 'empty' | 'screen' | null {
  const size = image.getSize()
  if (size.width !== width || size.height !== height + MARK_ROWS) return null
  const pixels = image.toBitmap()
  const row = width * 4
  // Display colour profiles can shift a value a little.
  if (Math.abs((pixels[height * row] ?? 255) - mark) > 32) return null
  const background = (height + 1) * row
  for (let index = 0; index < height * row; index += 1)
    if (pixels[index] !== pixels[background + (index % 4)]) return 'screen'
  return 'empty'
}

/** The screen once it has stopped changing. */
const nextImage = (page: WebContents, size: Size, mark: number, acceptBlank: boolean): Promise<NativeImage> =>
  new Promise((resolve, reject) => {
    let last: NativeImage | undefined
    let shows = false
    let overdue = false
    let quiet: NodeJS.Timeout | undefined
    const finish = () => {
      overdue = true
      if (!last) return
      clearTimeout(quiet)
      clearTimeout(limit)
      page.off('paint', onPaint)
      if (shows || acceptBlank) resolve(last.crop({ x: 0, y: 0, ...size }))
      else reject(blank())
    }
    let limit = setTimeout(finish, EMPTY_WAIT_MS)
    const onPaint = (_event: unknown, _dirty: unknown, image: NativeImage) => {
      const content = readFrame(image, size, mark)
      if (content === null) return
      last = image
      if (content === 'screen') shows = true
      if (overdue) return finish()
      if (content === 'empty') return
      if (!quiet) {
        clearTimeout(limit)
        limit = setTimeout(finish, SETTLE_MAX_MS)
      }
      clearTimeout(quiet)
      quiet = setTimeout(finish, QUIET_MS)
    }
    page.on('paint', onPaint)
    page.invalidate()
  })

/**
 * Takes the frames the window paints. Chromium's own screenshot command ends the whole app when the page's process
 * dies while it runs.
 */
async function capture(target: CaptureWindow, request: HostDesignCapture): Promise<string> {
  const { window } = target
  if (window.isDestroyed() || window.webContents.isCrashed()) throw new Error('The window is gone')
  const page = window.webContents
  const scale = designCaptureScale(request)
  const image = { width: Math.round(request.width * scale), height: Math.round(request.height * scale) }
  target.url = request.url
  target.mark = target.mark === 0 ? 1 : 0
  const mark = MARKS[target.mark]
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
    window.setContentSize(image.width, image.height + MARK_ROWS)
    await Promise.race([page.loadURL(wrapperOf(request, image, scale, mark)), gone])
    if (status !== 200) throw new Error(`The screen answered ${status}`)
    const drawn = await Promise.race([nextImage(page, image, mark, request.acceptBlank), gone])
    return drawn.toJPEG(JPEG_QUALITY).toString('base64')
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
    acquire: Effect.acquireRelease(Effect.tryPromise({ try: openWindow, catch: failed }), ({ window }) =>
      // Destroying a window while Electron reports that its process ended can end the whole app.
      Effect.sync(() => {
        setImmediate(() => {
          if (!window.isDestroyed()) window.destroy()
        })
      }),
    ).pipe(Effect.tap(({ window }) => Effect.sync(() => captureWindows.add(window)))),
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
      const target = yield* Pool.get(windows)
      return yield* Effect.tryPromise({
        try: () => capture(target, request),
        catch: error => (error instanceof HostCapabilityError ? error : failed()),
      }).pipe(
        Effect.timeoutOrElse({ duration: CAPTURE_TIMEOUT, orElse: () => Effect.fail(failed()) }),
        Effect.tapError(error => (error.code === 'blank' ? Effect.void : Pool.invalidate(windows, target))),
      )
    },
    Effect.scoped,
    // Now and then a capture fails for no fault of the screen; a new window draws it.
    Effect.retry({ times: 1, while: error => error.code === 'failed' }),
  )
})
