import { execFileSync } from 'node:child_process'

import { describe, expect, it } from 'vitest'

import { launchdAgent, launcherScript, systemdUnit, windowsLauncher, windowsTask } from '../src/service-definition.js'
import { userPath } from '../src/user-path.js'

const settings = {
  node: '/opt/my node/bin/node',
  entry: "/home/o'neil/watchtower.js",
  dataDir: '/data/100% "$HOME" & <co>',
  path: '/a b:/c%d',
}

describe('service definitions', () => {
  it('escapes what systemd would expand or split', () => {
    const unit = systemdUnit(settings)
    expect(unit).toContain(
      String.raw`ExecStart="/opt/my node/bin/node" "/home/o'neil/watchtower.js" "serve" "--data-dir" "/data/100%% \"$$HOME\" & <co>"`,
    )
    expect(unit).toContain('Environment="PATH=/a b:/c%%d"')
  })

  it('escapes XML for launchd', () => {
    expect(launchdAgent(settings)).toContain('<string>/data/100% "$HOME" &amp; &lt;co&gt;</string>')
  })

  it.skipIf(process.platform === 'win32')('gives the launcher the data folder, unless another is named', () => {
    const script = launcherScript(settings).replace(/^exec .*$/m, 'printf %s "$WATCHTOWER_DATA_DIR"')
    const run = (env: NodeJS.ProcessEnv) => execFileSync('/bin/sh', ['-c', script], { encoding: 'utf8', env })
    expect(run({})).toBe(settings.dataDir)
    expect(run({ WATCHTOWER_DATA_DIR: '/other' })).toBe('/other')
  })

  it.skipIf(process.platform === 'win32')('leaves out the tools pnpm adds to PATH', () => {
    const path = '/repo/node_modules/.bin:/pnpm/dist/node-gyp-bin:/home/me/.local/bin:/usr/bin'
    expect(userPath(path)).toBe('/home/me/.local/bin:/usr/bin')
  })

  it('quotes paths in the launcher', () => {
    expect(launcherScript(settings)).toContain(`exec '/opt/my node/bin/node' '/home/o'\\''neil/watchtower.js' "$@"`)
  })

  it('escapes what Windows would expand or split', () => {
    const windows = {
      ...settings,
      node: 'C:\\Program Files\\node.exe',
      entry: 'C:\\R&D\\cli.js',
      dataDir: 'D:\\100%\\',
    }
    expect(windowsTask(windows, 'PC\\Zoë')).toContain(
      String.raw`<Arguments>--headless "C:\Program Files\node.exe" "C:\R&amp;D\cli.js" "service" "run" "--data-dir" "D:\100%\\"</Arguments>`,
    )
    expect(windowsLauncher(windows)).toContain('set "WATCHTOWER_DATA_DIR=D:\\100%%\\"\r\n')
  })
})
