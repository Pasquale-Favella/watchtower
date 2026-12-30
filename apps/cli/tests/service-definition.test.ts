import { describe, expect, it } from 'vitest'

import { launchdAgent, launcherScript, systemdUnit } from '../src/service-definition.js'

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

  it('quotes paths in the launcher', () => {
    expect(launcherScript(settings)).toContain(`exec '/opt/my node/bin/node' '/home/o'\\''neil/watchtower.js' "$@"`)
  })
})
