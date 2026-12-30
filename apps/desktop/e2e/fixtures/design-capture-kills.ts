import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import * as Effect from 'effect/Effect'
import { app, BrowserWindow } from 'electron'

import { makeDesignCapture } from '../../src/platform/electron/main/design-capture.js'

const CAPTURES = 200
/** An image of a blank screen is shorter than this. */
const BLANK_MAX = 5000
const rows = Array.from({ length: 300 }, (_, row) => `<p style="box-shadow:0 4px 20px #0005">Row ${row}</p>`).join('')

/** Draws screens while the process of every other page is killed, then ends with 0 when enough images arrived. */
async function run(): Promise<boolean> {
  const server = createServer((_request, response) => {
    response
      .setHeader('content-type', 'text/html')
      .end(`<!doctype html><style>@keyframes s{to{opacity:.4}}p:first-child{animation:s 1s infinite}</style>${rows}`)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/design/screen`

  // Nothing is drawn while the app has no window of its own.
  const own = new BrowserWindow({ show: false })
  let loads = 0
  app.on('web-contents-created', (_event, page) => {
    page.on('did-finish-load', () => {
      if (!page.getURL().startsWith('data:')) return
      loads += 1
      if (loads % 2 !== 0) return
      const pid = page.getOSProcessId()
      // Most die while they are drawn, some later, while the window waits or draws the next screen.
      setTimeout(
        () => {
          // Its window may have been closed meanwhile.
          if (!page.isDestroyed() && page.getOSProcessId() === pid) process.kill(pid, 'SIGKILL')
        },
        loads % 8 === 0 ? 120 : loads % 24,
      )
    })
  })

  const drawn = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const capture = yield* makeDesignCapture
        const results = yield* Effect.forEach(
          Array.from({ length: CAPTURES }, (_, index) => `${base}/${index}`),
          url => Effect.exit(capture({ url, width: 390, height: 844, longSide: 480 })),
          { concurrency: 2 },
        )
        return results.filter(result => result._tag === 'Success' && result.value.length > BLANK_MAX).length
      }),
    ),
  )
  own.destroy()
  console.log(JSON.stringify({ drawn, loads }))
  return drawn >= CAPTURES / 4
}

app.on('window-all-closed', () => undefined)
void app
  .whenReady()
  .then(run)
  .then(
    enough => app.exit(enough ? 0 : 1),
    (cause: unknown) => {
      console.error(cause)
      app.exit(1)
    },
  )
