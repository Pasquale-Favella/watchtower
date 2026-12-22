import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect, test } from '@playwright/test'

import { dismissOnboarding, withApp } from './app'

/**
 * The preload stops waiting for a held connection after 10 s, so a slower start would show the user a connection error.
 */
const STARTUP_LIMIT_MS = 10_000

function firstServed(dataDir: string, op: string): number | undefined {
  const logs = join(dataDir, 'logs')
  const times = readdirSync(logs)
    .filter(name => name.startsWith('operational'))
    .flatMap(name => readFileSync(join(logs, name), 'utf8').split('\n'))
    .filter(line => line.includes(`"op":"${op}"`))
    .map(line => Date.parse((JSON.parse(line) as { readonly time: string }).time))
  return times.length === 0 ? undefined : Math.min(...times)
}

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
