import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect, test } from '@playwright/test'

import { dismissOnboarding, waitForAnyVisible, withApp } from './app'
import { switchVertical } from './verticals'

/** The server holds its pid in the data directory's lock while it runs; NaN while there is none. */
function serverPid(dataDir: string): number {
  try {
    return Number.parseInt(readFileSync(join(dataDir, 'server.lock'), 'utf8'), 10)
  } catch {
    return Number.NaN
  }
}

/** ADR 0060: a crashed server is restarted by the shell, and the open window reconnects to it. */
test('a crashed server is restarted and the window reconnects', async () => {
  await withApp(async ({ app, window }) => {
    await dismissOnboarding(window)
    await switchVertical(window, 'Analytics')
    const dataDir = await app.evaluate(({ app }) => app.getPath('userData'))
    const crashed = serverPid(dataDir)
    expect(crashed).toBeGreaterThan(0)

    process.kill(crashed, 'SIGKILL')
    await expect
      .poll(
        () => {
          const pid = serverPid(dataDir)
          return Number.isNaN(pid) || pid === crashed ? 'waiting' : 'restarted'
        },
        { timeout: 30_000 },
      )
      .toBe('restarted')

    // A view that was not loaded before the crash reads its data from the new server.
    await window.getByRole('button', { name: 'Sessions', exact: true }).click()
    await waitForAnyVisible([
      window.getByRole('textbox', { name: 'Search sessions' }),
      window.getByText('No sessions in this range yet.'),
    ])
    const log = readFileSync(join(dataDir, 'logs', 'operational-shell.log'), 'utf8')
    expect(log).toContain('server.lost')
    expect(log).toContain('server.restarted')
  })
})
