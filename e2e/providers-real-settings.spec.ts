import { copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, type Locator, type Page, test } from '@playwright/test'

import { dismissOnboarding, launchApp, type LaunchedApp } from './app'

/** A real profile: drivers toggled off (bare `{ driver, enabled: false }`), Antigravity set up, favourite models. */
const SETTINGS_FIXTURE = join(__dirname, 'fixtures', 'harness-settings-toggled-off.json')

/** Opens Settings > Workspace > Providers and returns the Providers list. */
async function openProviders(window: Page): Promise<{ dialog: Locator; list: Locator }> {
  await window.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = window.getByRole('dialog', { name: 'Settings', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Workspace', exact: true }).click()
  await dialog.getByRole('button', { name: 'Providers', exact: true }).click()
  const list = dialog.getByRole('navigation', { name: 'Providers', exact: true })
  await expect(list).toBeVisible()
  return { dialog, list }
}

async function expectDetectedAgentsListed(list: Locator): Promise<void> {
  for (const name of ['Claude Code', 'Codex', 'OpenCode'])
    await expect(list.getByRole('button', { name: `Select ${name}`, exact: true })).toBeVisible({ timeout: 60_000 })
}

// The lifecycle snapshot a window starts from must carry the harness rows main already detected: a window that
// subscribes after detection finished (a reload, a reconnect) gets no further HarnessesChanged until the next probe.
test('Providers lists the detected agents of a real profile, also after the window reloads', async () => {
  let launched: LaunchedApp | undefined
  try {
    launched = await launchApp(tmpdir(), async profile => {
      copyFileSync(SETTINGS_FIXTURE, join(profile, 'harness-settings.json'))
    })
    const { window } = launched
    await dismissOnboarding(window)
    const first = await openProviders(window)
    await expectDetectedAgentsListed(first.list)
    // Drivers the user only toggled off, and that this machine does not have, are noise: Add provider offers them.
    for (const name of ['Grok Build', 'Gemini CLI', 'Goose', 'Qwen Code', 'Kimi CLI', 'Cline', 'Kilo Code', 'Droid'])
      await expect(first.list.getByRole('button', { name: `Select ${name}`, exact: true })).toHaveCount(0)
    // Let every probe settle: after the last one main publishes no further HarnessesChanged.
    await expect(first.list.getByText('Checking…', { exact: true })).toHaveCount(0, { timeout: 120_000 })
    await first.dialog.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(first.dialog).toBeHidden()

    // A reloaded window starts from the lifecycle snapshot alone.
    await window.reload()
    await expect(window.getByRole('button', { name: 'Settings', exact: true })).toBeVisible()
    const second = await openProviders(window)
    await expectDetectedAgentsListed(second.list)
    await second.dialog.getByRole('button', { name: 'Done', exact: true }).click()
    expect(launched.pageErrors).toEqual([])
  } finally {
    await launched?.close()
  }
})
