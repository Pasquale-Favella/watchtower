import { expect, type Locator, type Page, test } from '@playwright/test'

import { dismissOnboarding, withApp } from './app'

const BINARY_PATH = 'C:/watchtower-e2e/codex-cli.exe'
const RESET_BINARY_PATH = 'C:/watchtower-e2e/codex-reset.exe'

/** Opens Settings > Workspace > Providers and returns the Settings dialog. */
async function openProviders(window: Page): Promise<Locator> {
  await window.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = window.getByRole('dialog', { name: 'Settings', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Workspace', exact: true }).click()
  await dialog.getByRole('button', { name: 'Providers', exact: true }).click()
  await expect(dialog.getByRole('navigation', { name: 'Providers', exact: true })).toBeVisible()
  return dialog
}

/** Selects Codex in the Providers list (expanding "More" when it is not detected) and returns its settings region. */
async function selectCodex(dialog: Locator): Promise<Locator> {
  const list = dialog.getByRole('navigation', { name: 'Providers', exact: true })
  const more = list.getByRole('button', { name: /^More \(\d+\)$/ })
  if ((await more.count()) > 0 && (await more.getAttribute('aria-expanded')) !== 'true') await more.click()
  await list.getByRole('button', { name: /^Codex\b/ }).click()
  const region = dialog.getByRole('region', { name: 'Codex settings', exact: true })
  await expect(region).toBeVisible()
  return region
}

test('Providers pane persists a Harness enablement and binary path across a reopen', async () => {
  await withApp(async ({ window }) => {
    await dismissOnboarding(window)
    const dialog = await openProviders(window)
    const codex = await selectCodex(dialog)

    const enabled = codex.getByRole('switch', { name: 'Enabled', exact: true })
    await expect(enabled).toBeChecked()
    const binary = codex.getByRole('textbox', { name: 'Binary path', exact: true })
    await binary.fill(BINARY_PATH)
    await binary.press('Tab')
    // The switch reflects the saved view, so waiting for it to flip also waits for the save that came first.
    await enabled.click()
    await expect(enabled).not.toBeChecked()

    await dialog.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(dialog).toBeHidden()
    await window.reload()
    await expect(window.getByRole('button', { name: 'Settings', exact: true })).toBeVisible()

    const reopened = await openProviders(window)
    const codexAgain = await selectCodex(reopened)
    await expect(codexAgain.getByRole('switch', { name: 'Enabled', exact: true })).not.toBeChecked()
    await expect(codexAgain.getByRole('textbox', { name: 'Binary path', exact: true })).toHaveValue(BINARY_PATH)
    await reopened.getByRole('button', { name: 'Done', exact: true }).click()
  })
})

/** Adds a plain variable to Codex through the Environment section and returns its row and value field. */
async function addVariable(codex: Locator) {
  await codex.getByRole('button', { name: 'Add variable', exact: true }).click()
  await codex.getByRole('textbox', { name: 'Name of new variable', exact: true }).fill('WATCHTOWER_E2E_FLAG')
  const value = codex.getByRole('textbox', { name: 'Value of WATCHTOWER_E2E_FLAG', exact: true })
  await value.fill('on')
  await value.press('Enter')
  const variable = codex.getByRole('group', { name: 'Environment variable WATCHTOWER_E2E_FLAG', exact: true })
  await expect(variable).toBeVisible()
  return { variable, value }
}

test('Providers pane saves environment variables, survives Refresh, and resets to defaults', async () => {
  await withApp(async ({ window }) => {
    await dismissOnboarding(window)
    const dialog = await openProviders(window)
    const codex = await selectCodex(dialog)

    const binary = codex.getByRole('textbox', { name: 'Binary path', exact: true })
    await binary.fill(RESET_BINARY_PATH)
    await binary.press('Tab')
    const { variable, value } = await addVariable(codex)

    const refresh = dialog.getByRole('button', { name: 'Refresh', exact: true })
    await refresh.click()
    // Refresh re-probes every Harness, which takes about 20 seconds on a machine without agents on PATH.
    await expect(refresh).toBeEnabled({ timeout: 120_000 })
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    await expect(variable).toBeVisible()
    await expect(value).toHaveValue('on')

    await codex.getByRole('button', { name: 'Reset to defaults', exact: true }).click()
    await codex.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(codex.getByRole('button', { name: 'Reset to defaults', exact: true })).toBeDisabled()
    await expect(binary).toHaveValue('')

    // Reset is saved in main: the variable and the binary path are gone after a reopen.
    await dialog.getByRole('button', { name: 'Done', exact: true }).click()
    await window.reload()
    await expect(window.getByRole('button', { name: 'Settings', exact: true })).toBeVisible()
    const reopened = await openProviders(window)
    const codexAgain = await selectCodex(reopened)
    await expect(codexAgain.getByText('No variables.', { exact: true })).toBeVisible()
    await expect(codexAgain.getByRole('textbox', { name: 'Binary path', exact: true })).toHaveValue('')
    // Let the re-probe that follows the reload finish before the app is closed, so teardown never races it.
    const reprobe = reopened.getByRole('button', { name: 'Refresh', exact: true })
    await reprobe.click()
    await expect(reprobe).toBeEnabled({ timeout: 120_000 })
    await reopened.getByRole('button', { name: 'Done', exact: true }).click()
  })
})

// A row typed in this session keeps its client-side id after it is saved, so Reset must still recognise it as the
// stored variable that went away instead of keeping it as an unsaved draft the next save would send back to main.
test('Reset removes the variable row from the open Environment section', async () => {
  await withApp(async ({ window }) => {
    await dismissOnboarding(window)
    const dialog = await openProviders(window)
    const codex = await selectCodex(dialog)
    const { variable } = await addVariable(codex)

    await codex.getByRole('button', { name: 'Reset to defaults', exact: true }).click()
    await codex.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(variable).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  })
})
