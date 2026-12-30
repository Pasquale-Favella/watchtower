import type { HostDesignCapture } from '@watchtower/shared/rpc/host'
import { HostCapabilityError } from '@watchtower/shared/rpc/host'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as RcRef from 'effect/RcRef'
import * as Semaphore from 'effect/Semaphore'
import { BrowserWindow } from 'electron'

const IDLE = Duration.seconds(5)
const CAPTURE_TIMEOUT = Duration.seconds(10)
const WEBP_QUALITY = 80

/** Screens hold HTML nobody reviewed: the page gets no script and may not leave its address. */
const openCaptureWindow = Effect.acquireRelease(
  Effect.promise(async () => {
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
    window.webContents.on('will-frame-navigate', event => event.preventDefault())
    // Overriding the metrics of a page that never loaded crashes the renderer.
    await window.loadURL('about:blank')
    window.webContents.debugger.attach('1.3')
    return window
  }),
  window =>
    Effect.sync(() => {
      if (!window.isDestroyed()) window.destroy()
    }),
)

const isScreenAddress = (value: string): boolean => {
  const url = URL.parse(value)
  return url?.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname.startsWith('/design/')
}

/** Draws one screen at a time in a hidden window, which closes when nothing asks for a while. */
export const makeDesignCapture = Effect.gen(function* () {
  const windows = yield* RcRef.make({ acquire: openCaptureWindow, idleTimeToLive: IDLE })
  const oneAtATime = yield* Semaphore.make(1)

  return Effect.fn('DesignCapture.capture')(
    function* ({ url, width, height, longSide }: HostDesignCapture) {
      if (!isScreenAddress(url)) return yield* new HostCapabilityError({ code: 'failed' })
      const window = yield* RcRef.get(windows)
      // This window must not keep the app running after the user closed the others.
      if (BrowserWindow.getAllWindows().every(other => other === window)) {
        yield* RcRef.invalidate(windows)
        return yield* new HostCapabilityError({ code: 'unavailable' })
      }
      const page = window.webContents
      return yield* Effect.tryPromise({
        try: async () => {
          await page.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
            width,
            height,
            deviceScaleFactor: Math.min(1, longSide / Math.max(width, height)),
            mobile: false,
          })
          await page.loadURL(url)
          const shot = (await page.debugger.sendCommand('Page.captureScreenshot', {
            format: 'webp',
            quality: WEBP_QUALITY,
          })) as { readonly data: string }
          return shot.data
        },
        catch: () => new HostCapabilityError({ code: 'failed' }),
      }).pipe(
        Effect.timeoutOrElse({
          duration: CAPTURE_TIMEOUT,
          orElse: () => Effect.fail(new HostCapabilityError({ code: 'failed' })),
        }),
        Effect.tapError(() => RcRef.invalidate(windows)),
      )
    },
    Effect.scoped,
    // Now and then a capture fails for no fault of the screen; a new window draws it.
    Effect.retry({ times: 1, while: error => error.code === 'failed' }),
    oneAtATime.withPermits(1),
  )
})
