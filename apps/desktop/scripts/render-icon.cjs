'use strict'
// Electron entry, spawned by generate-icons.cjs.

const { app, BrowserWindow, nativeImage } = require('electron')
const { mkdirSync, readFileSync, writeFileSync } = require('fs')
const { dirname, join } = require('path')

const SIZE = 1024
// Dark-theme primary cyan (main.css); legible on light and dark system chrome.
const BRAND = '#06b6d4'
// Centered on the artwork: viewBox 190 44 960 1008, side 1152 for a small optical pad.
const SQUARE_VIEWBOX = '94 -28 1152 1152'

const root = join(__dirname, '..')
const outPath = join(root, 'build', 'icon.png')

const fail = message => {
  console.error(`[icons] ${message}`)
  app.exit(1)
}

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const svg = readFileSync(join(root, '..', '..', 'assets', 'watchtower-logo.svg'), 'utf8')
  if (!/<svg/.test(svg)) return fail('source is not an SVG')

  const framed = svg.replace(
    /<svg[^>]*>/,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${SQUARE_VIEWBOX}" width="${SIZE}" height="${SIZE}" fill="${BRAND}">`,
  )
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:transparent}</style></head><body><img id="src" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(framed)}" alt="" style="display:none"><canvas id="out" width="${SIZE}" height="${SIZE}"></canvas><script>
  const img = document.getElementById('src')
  const done = (result) => { window.__iconResult = result }
  img.decode().then(() => {
    // Rasterize at the canvas's own backing-store resolution (1024²), so the
    // output is an exact square with a clean transparent background — no
    // capturePage involved (its offscreen buffer is DPI-scaled and can come
    // back truncated, e.g. 1280×1020, which clips the artwork).
    const canvas = document.getElementById('out')
    canvas.getContext('2d').drawImage(img, 0, 0, ${SIZE}, ${SIZE})
    done(canvas.toDataURL('image/png'))
  }).catch((err) => done('error: ' + err))
</script></body></html>`

  const win = new BrowserWindow({
    width: SIZE,
    height: SIZE,
    useContentSize: true,
    show: false,
    frame: false,
    transparent: true,
    webPreferences: { offscreen: true, backgroundThrottling: false },
  })

  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    // Decoding and painting need a frame after load.
    let dataUrl = await win.webContents.executeJavaScript('window.__iconResult')
    for (let i = 0; i < 20 && !dataUrl; i++) {
      await new Promise(resolve => setTimeout(resolve, 100))
      dataUrl = await win.webContents.executeJavaScript('window.__iconResult')
    }
    if (!dataUrl) return fail('canvas rasterization never returned a result')
    if (dataUrl.startsWith('error:')) return fail(`SVG rasterization failed: ${dataUrl.slice(6)}`)

    const image = nativeImage.createFromDataURL(dataUrl)
    if (image.isEmpty()) return fail('rasterized result was empty')
    const size = image.getSize()
    if (size.width !== SIZE || size.height !== SIZE) {
      return fail(`rasterized to ${size.width}×${size.height}, expected ${SIZE}²`)
    }

    // The corner must be transparent (BGRA), or the taskbar shows a white square.
    const bgra = image.toBitmap()
    const alpha = bgra[3]
    if (alpha > 0) {
      console.warn(`[icons] warning: icon background is not transparent (corner alpha ${alpha}) — check the SVG frame.`)
    }

    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, image.toPNG())
    console.log(`[icons] wrote ${outPath}`)
    app.exit(0)
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err))
  }
})
