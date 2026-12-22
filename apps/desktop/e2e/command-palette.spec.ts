import { expect, test } from '@playwright/test'

import { dismissOnboarding, withApp } from './app'
import { switchVertical } from './verticals'

test('palette opens, filters, and navigates to Models', async () => {
  await withApp(async ({ window }) => {
    await test.step('dismiss first-run onboarding', () => dismissOnboarding(window))
    await switchVertical(window, 'Analytics')

    const input = window.getByPlaceholder('Go to a section or run an action...')
    await test.step('open command palette', async () => {
      await window.keyboard.press('ControlOrMeta+k')
      await expect(input).toBeVisible()
    })

    const row = window.getByRole('option', { name: 'Models' })
    await test.step('filter for Models', async () => {
      await input.fill('Models')
      await expect(row).toBeVisible()
    })

    await test.step('navigate to Models', async () => {
      await input.press('Enter')
      await expect(window.getByRole('dialog')).toBeHidden()
      await expect(window.getByRole('tab', { name: 'By model' })).toBeVisible({ timeout: 30_000 })
    })
  })
})
