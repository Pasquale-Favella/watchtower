import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect, test } from '@playwright/test'

import { dismissOnboarding, withApp } from './app'

/** The shell and the server once waited 15 s for each other while the server started. The preload stops waiting for a
 *  held connection after 10 s, so a slower start also shows the user a connection error. */
const STARTUP_LIMIT_MS = 10_000

/** When the server first finished a request, from the span records of its operational log. */
function firstServed(dataDir: string, op: string): number | undefined {
  const logs = join(dataDir, 'logs')
  const times = readdirSync(logs)
    .filter(name => name.startsWith('operational'))
    .flatMap(name => readFileSync(join(logs, name), 'utf8').split('\n'))
    .filter(line => line.includes(`"op":"${op}"`))
    .map(line => Date.parse((JSON.parse(line) as { readonly time: string }).time))
  return times.length === 0 ? undefined : Math.min(...times)
}

/** ADR 0060: the window opens before the server starts, and neither process waits for the other to finish starting. */
test('the first window reaches a working workspace without waiting out a startup timeout', async () => {
  await withApp(async ({ app, window }) => {
    const opened = await window.evaluate(() => performance.timeOrigin)
    await dismissOnboarding(window)
    await expect(window.locator('main[aria-label="Agent workspace"] [contenteditable="true"]')).toBeVisible()

    const dataDir = await app.evaluate(({ app }) => app.getPath('userData'))
    const served = firstServed(dataDir, 'rpc.workspace.workspace:listProjects')
    expect(served, 'the server recorded no project list').toBeDefined()
    expect((served ?? Number.NaN) - opened).toBeLessThan(STARTUP_LIMIT_MS)
  })
})
