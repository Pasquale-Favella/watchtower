import { expect, type Locator, type Page, test } from '@playwright/test'

import { dismissOnboarding, withApp } from './app'

const FAKE_ACP_PATH = 'C:/watchtower-e2e/missing-acp-agent.exe'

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

/** Opens Add provider from the header and returns the wizard. */
async function openAddProvider(window: Page, settings: Locator): Promise<Locator> {
  await settings.getByRole('button', { name: 'Add provider', exact: true }).first().click()
  const wizard = window.getByRole('dialog', { name: 'Add provider', exact: true })
  await expect(wizard).toBeVisible()
  return wizard
}

test('Add provider creates a second Claude through Identity and Config, selects it, and deletes it with a confirm', async () => {
  await withApp(async ({ window }) => {
    await dismissOnboarding(window)
    const settings = await openProviders(window)
    const list = settings.getByRole('navigation', { name: 'Providers', exact: true })
    const wizard = await openAddProvider(window, settings)

    // Provider step: the featured grid, and more drivers behind Show more.
    const featured = wizard.getByRole('radiogroup', { name: 'Providers', exact: true })
    await expect(featured.getByRole('radio', { name: 'Claude Code', exact: true })).toBeVisible()
    await expect(featured.getByRole('radio', { name: 'Codex', exact: true })).toBeVisible()
    await expect(wizard.getByRole('radiogroup', { name: 'More providers', exact: true })).toBeHidden()
    await wizard.getByRole('button', { name: 'Show more', exact: true }).click()
    await expect(
      wizard
        .getByRole('radiogroup', { name: 'More providers', exact: true })
        .getByRole('radio', { name: 'Gemini CLI' }),
    ).toBeVisible()
    await wizard.getByRole('button', { name: 'Show less', exact: true }).click()

    await featured.getByRole('radio', { name: 'Claude Code', exact: true }).click()
    await wizard.getByRole('button', { name: 'Next', exact: true }).click()

    // Identity step.
    await wizard.getByRole('textbox', { name: 'Label', exact: true }).fill('Work Claude')
    await wizard.getByRole('textbox', { name: 'Instance ID', exact: true }).fill('claude_e2e_work')
    await wizard.getByRole('button', { name: 'Next', exact: true }).click()

    // Config step ends in Add instance.
    await expect(wizard.getByRole('textbox', { name: 'Binary path', exact: true })).toBeVisible()
    await wizard.getByRole('button', { name: 'Add instance', exact: true }).click()
    await expect(wizard).toBeHidden()

    // The new row appears and is the selected one, with its own settings on screen.
    const row = list.getByRole('button', { name: 'Select Work Claude', exact: true })
    await expect(row).toBeVisible()
    await expect(row).toHaveAttribute('aria-pressed', 'true')
    const region = settings.getByRole('region', { name: 'Work Claude settings', exact: true })
    await expect(region).toBeVisible()

    // Delete it with a confirm.
    await region.getByRole('button', { name: 'Delete Work Claude', exact: true }).click()
    const confirm = window.getByRole('alertdialog')
    await expect(confirm).toContainText('Delete Work Claude?')
    await confirm.getByRole('button', { name: 'Delete provider', exact: true }).click()
    await expect(row).toHaveCount(0)
    await expect(list.getByRole('button', { name: 'Select Claude Code', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await settings.getByRole('button', { name: 'Done', exact: true }).click()
  })
})

test('Providers lists only what is installed or configured, and Add provider sets up an unlisted default in place', async () => {
  await withApp(async ({ window }) => {
    await dismissOnboarding(window)
    const settings = await openProviders(window)
    const list = settings.getByRole('navigation', { name: 'Providers', exact: true })

    // The test profile detects the bundled agents; Gemini CLI, Goose and Grok Build are not on this machine.
    await expect(list.getByRole('button', { name: 'Select Claude Code', exact: true })).toBeVisible()
    for (const name of ['Gemini CLI', 'Goose', 'Grok Build', 'Antigravity'])
      await expect(list.getByRole('button', { name: `Select ${name}`, exact: true })).toHaveCount(0)

    // Add provider still offers every driver, and picking an unlisted one creates its default instance (id `gemini`).
    const wizard = await openAddProvider(window, settings)
    await wizard.getByRole('button', { name: 'Show more', exact: true }).click()
    await wizard
      .getByRole('radiogroup', { name: 'More providers', exact: true })
      .getByRole('radio', { name: 'Gemini CLI', exact: true })
      .click()
    await wizard.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(wizard.getByRole('textbox', { name: 'Instance ID', exact: true })).toHaveValue('gemini')
    await wizard.getByRole('button', { name: 'Next', exact: true }).click()
    await wizard.getByRole('button', { name: 'Add instance', exact: true }).click()
    await expect(wizard).toBeHidden()

    const row = list.getByRole('button', { name: 'Select Gemini CLI', exact: true })
    await expect(row).toBeVisible()
    await expect(row).toHaveAttribute('aria-pressed', 'true')
    await expect(settings.getByRole('switch', { name: 'Enable Gemini CLI', exact: true })).toBeChecked()
    await expect(settings.getByRole('region', { name: 'Gemini CLI settings', exact: true })).toBeVisible()
    await settings.getByRole('button', { name: 'Done', exact: true }).click()
  })
})

test('Configure manually creates a local ACP agent with a missing executable and shows its status error', async () => {
  await withApp(async ({ window }) => {
    await dismissOnboarding(window)
    const settings = await openProviders(window)
    const list = settings.getByRole('navigation', { name: 'Providers', exact: true })
    const wizard = await openAddProvider(window, settings)

    await wizard.getByRole('button', { name: 'Show more', exact: true }).click()
    await wizard.getByRole('button', { name: 'Configure manually', exact: true }).click()
    const executable = wizard.getByRole('textbox', { name: 'Executable', exact: true })
    await expect(executable).toBeFocused()

    // Next without an executable stays on the Provider step and flags the field.
    await wizard.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(executable).toHaveAttribute('aria-invalid', 'true')
    await executable.fill(FAKE_ACP_PATH)
    await expect(executable).not.toHaveAttribute('aria-invalid', 'true')
    await wizard.getByRole('button', { name: 'Next', exact: true }).click()

    await wizard.getByRole('textbox', { name: 'Label', exact: true }).fill('Missing ACP')
    await wizard.getByRole('button', { name: 'Add instance', exact: true }).click()
    await expect(wizard).toBeHidden()

    const row = list.getByRole('button', { name: 'Select Missing ACP', exact: true })
    await expect(row).toBeVisible()
    await expect(row).toHaveAttribute('aria-pressed', 'true')
    const region = settings.getByRole('region', { name: 'Missing ACP settings', exact: true })
    await expect(region).toBeVisible()
    // The lifecycle probe cannot start the executable: the instance reports itself unavailable.
    await expect(region.getByRole('img', { name: 'Unavailable', exact: true })).toBeVisible({ timeout: 120_000 })

    await region.getByRole('button', { name: 'Delete Missing ACP', exact: true }).click()
    await window.getByRole('alertdialog').getByRole('button', { name: 'Delete provider', exact: true }).click()
    await expect(row).toHaveCount(0)
    await settings.getByRole('button', { name: 'Done', exact: true }).click()
  })
})
