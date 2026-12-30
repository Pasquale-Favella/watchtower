import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import * as Effect from 'effect/Effect'
import { app, BrowserWindow, nativeImage } from 'electron'

import { makeDesignCapture } from '../../src/platform/electron/main/design-capture.js'
import { designCaptureScale } from '../../src/platform/electron/main/design-capture-scale.js'

const page = (style: string, body: string) => `<!doctype html><style>body{margin:0}${style}</style>${body}`
const card =
  '<div style="height:80px;margin:8px;background:#fff3;backdrop-filter:blur(12px);box-shadow:0 8px 30px #0006"></div>'
const animated = '@keyframes s{to{opacity:.4}}p{animation:s 1s infinite}'

/** The colour is the one in the middle of the left edge. The shadows of the glass cards darken it there. */
const SCREENS = [
  {
    path: 'glass',
    width: 390,
    height: 844,
    colour: [96, 36, 186],
    html: page('body{background:rgb(109,40,217)}', card.repeat(9)),
  },
  { path: 'red', width: 390, height: 844, colour: [255, 0, 0], html: page('body{background:rgb(255,0,0)}', '') },
  { path: 'wide', width: 1440, height: 900, colour: [0, 128, 0], html: page('body{background:rgb(0,128,0)}', '') },
  { path: 'blank', width: 390, height: 844, colour: [255, 255, 255], html: page('', '') },
  {
    path: 'enters',
    width: 390,
    height: 844,
    colour: [0, 0, 255],
    html: page(
      '@keyframes e{from{opacity:0}}html{background:#fff}div{height:844px;background:rgb(0,0,255);animation:e .3s}',
      '<div></div>',
    ),
  },
  {
    path: 'moves',
    width: 390,
    height: 844,
    colour: [255, 200, 0],
    html: page(`body{background:rgb(255,200,0)}${animated}`, '<p style="margin-left:80px">Row'),
  },
  { path: 'thin', width: 10_000, height: 20, colour: [0, 0, 0], html: page('body{background:#000}', '') },
] as const
/** The first three draw at once, and follow each other in the same window. */
const QUICK = SCREENS.slice(0, 3)
const ORDER = [...Array.from({ length: 50 }, () => QUICK).flat(), ...SCREENS]
const KILLED_CAPTURES = 200

const problemOf = (screen: (typeof SCREENS)[number], jpeg: string): string | null => {
  const image = nativeImage.createFromBuffer(Buffer.from(jpeg, 'base64'))
  const { width, height } = image.getSize()
  const scale = designCaptureScale({ width: screen.width, height: screen.height, longSide: 480 })
  if (width !== Math.round(screen.width * scale) || height !== Math.round(screen.height * scale))
    return `${screen.path} is ${width} by ${height}`
  const at = Math.floor(height / 2) * width * 4
  const [blue = 0, green = 0, red = 0] = image.toBitmap().subarray(at, at + 3)
  const near = [red, green, blue].every((value, index) => Math.abs(value - (screen.colour[index] ?? 0)) <= 12)
  return near ? null : `${screen.path} shows ${red},${green},${blue}`
}

/** Draws screens two at a time and checks each image, then draws while the pages are killed. */
const run = Effect.gen(function* () {
  const server = createServer((request, response) => {
    const screen = SCREENS.find(({ path }) => request.url?.startsWith(`/design/${path}/`))
    response.writeHead(screen ? 200 : 404, { 'content-type': 'text/html' }).end(screen?.html ?? 'Not found')
  }).listen(0, '127.0.0.1')
  yield* Effect.promise(() => once(server, 'listening'))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/design`
  const capture = yield* makeDesignCapture
  const draw = (screen: (typeof SCREENS)[number], index: number, acceptBlank = true) =>
    capture({
      url: `${base}/${screen.path}/${index}`,
      width: screen.width,
      height: screen.height,
      longSide: 480,
      acceptBlank,
    })

  const problems = yield* Effect.forEach(
    ORDER,
    (screen, index) => Effect.map(draw(screen, index), jpeg => problemOf(screen, jpeg)),
    { concurrency: 2 },
  )
  const missing = yield* Effect.exit(
    capture({ url: `${base}/missing/0`, width: 390, height: 844, longSide: 480, acceptBlank: true }),
  )
  const [blank] = SCREENS.filter(({ path }) => path === 'blank')
  const refused = blank && (yield* Effect.flip(draw(blank, 1, false)))

  let loads = 0
  app.on('web-contents-created', (_event, contents) => {
    contents.on('did-finish-load', () => {
      if (!contents.getURL().startsWith('data:')) return
      loads += 1
      if (loads % 2 !== 0) return
      const pid = contents.getOSProcessId()
      // Most die while they are drawn, some later, while the window waits or draws the next screen.
      setTimeout(
        () => {
          // Its window may have been closed meanwhile.
          if (!contents.isDestroyed() && contents.getOSProcessId() === pid) process.kill(pid, 'SIGKILL')
        },
        loads % 8 === 0 ? 120 : loads % 24,
      )
    })
  })
  // The windows of the first part close when they are not used, so the ones to kill are new.
  yield* Effect.sleep('3 seconds')
  const killed = yield* Effect.forEach(
    Array.from({ length: KILLED_CAPTURES }, (_, index) => index),
    index => Effect.exit(draw(SCREENS[0], index)),
    { concurrency: 2 },
  )
  return {
    problems: problems.filter(problem => problem !== null),
    missing: missing._tag,
    refused: refused?.code,
    survivors: killed.filter(result => result._tag === 'Success').length >= KILLED_CAPTURES / 4,
    loads,
  }
})

app.on('window-all-closed', () => undefined)
void app
  .whenReady()
  .then(async () => {
    // Nothing is drawn while the app has no window of its own.
    const own = new BrowserWindow({ show: false })
    console.log(`RESULT ${JSON.stringify(await Effect.runPromise(Effect.scoped(run)))}`)
    own.destroy()
    app.exit(0)
  })
  .catch((cause: unknown) => {
    console.error(cause)
    app.exit(1)
  })
