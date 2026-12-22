import { expect, test } from '@playwright/test'

import { dismissOnboarding, expectSingleMainWindow, waitForAnyVisible, withApp } from './app'
import { switchVertical } from './verticals'

test('app boots, onboarding dismisses, sections navigate', async () => {
  await withApp(async ({ app, window }) => {
    await expect(window).toHaveTitle(/Watchtower/)
    await dismissOnboarding(window)
    await switchVertical(window, 'Analytics')

    const searchSessions = window.getByRole('textbox', { name: 'Search sessions' })
    const sessionsEmpty = window.getByText('No sessions in this range yet.')
    await window.getByRole('button', { name: 'Sessions', exact: true }).click()
    await waitForAnyVisible([searchSessions, sessionsEmpty])

    await window.getByRole('button', { name: 'Overview', exact: true }).click()
    await expect(searchSessions.or(sessionsEmpty)).toBeHidden()
    await expect(window.getByText('Total spend', { exact: true })).toBeVisible()
    await expectSingleMainWindow(app)
  })
})
