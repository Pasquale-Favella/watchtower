import { copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, type Locator, type Page, test } from '@playwright/test'

import { dismissOnboarding, launchApp, type LaunchedApp } from './app'

/** Drivers toggled off (bare `{ driver, enabled: false }`), Antigravity set up, favourite models. */
const SETTINGS_FIXTURE = join(__dirname, 'fixtures', 'harness-settings-toggled-off.json')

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

// A window that subscribes after detection finished gets no HarnessesChanged until the next probe, so its first
// snapshot must already carry the rows.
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
    for (const name of ['Grok Build', 'Gemini CLI', 'Goose', 'Qwen Code', 'Kimi CLI', 'Cline', 'Kilo Code', 'Droid'])
      await expect(first.list.getByRole('button', { name: `Select ${name}`, exact: true })).toHaveCount(0)
    await first.list.getByRole('button', { name: 'Select Antigravity', exact: true }).click()
    const cli = first.dialog.getByRole('group', { name: 'Antigravity CLI', exact: true })
    await expect(cli.getByText('antigravity.google/cli/install')).toBeVisible()
    await expect(cli.getByRole('button', { name: 'Copy update command', exact: true })).toBeVisible()
    // Let every probe settle: after the last one main publishes no further HarnessesChanged.
    await expect(first.list.getByText('Checking…', { exact: true })).toHaveCount(0, { timeout: 120_000 })
    await first.dialog.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(first.dialog).toBeHidden()

    // A reloaded window has only the lifecycle snapshot.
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
