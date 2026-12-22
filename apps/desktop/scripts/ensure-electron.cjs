// Corporate proxies can interrupt or silently skip Electron's postinstall download, leaving
// `node_modules/electron/dist` missing. Runs after every install and downloads it again only when missing.
'use strict'

const { existsSync, readFileSync } = require('fs')
const { dirname, join } = require('path')
const { execSync } = require('child_process')

// Resolved through Node to find the workspace's hoisted node_modules.
const electronDir = dirname(require.resolve('electron/package.json'))
const pathFile = join(electronDir, 'path.txt')
const distDir = join(electronDir, 'dist')

function binaryIsPresent() {
  if (!existsSync(distDir) || !existsSync(pathFile)) return false
  const binName = readFileSync(pathFile, 'utf8').trim()
  return binName.length > 0 && existsSync(join(distDir, binName))
}

if (process.env.ELECTRON_SKIP_BINARY_DOWNLOAD) {
  console.log('[ensure-electron] ELECTRON_SKIP_BINARY_DOWNLOAD is set, skipping check.')
  process.exit(0)
}

if (binaryIsPresent()) {
  console.log('[ensure-electron] Electron binary OK.')
  process.exit(0)
}

console.warn('[ensure-electron] Electron binary is missing — re-downloading…')
try {
  execSync(`${JSON.stringify(process.execPath)} ${JSON.stringify(join(electronDir, 'install.js'))}`, {
    stdio: 'inherit',
  })
  if (!binaryIsPresent()) {
    console.error(
      '[ensure-electron] Download finished but the binary is still missing. ' +
        'Check your network, proxy, or antivirus settings, then run `pnpm install` again.',
    )
    process.exit(1)
  }
  console.log('[ensure-electron] Electron binary restored.')
} catch (err) {
  console.error('[ensure-electron] Failed to download the Electron binary:', err.message || err)
  process.exit(1)
}
