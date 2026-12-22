import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { expect, test } from '@playwright/test'

import { dismissOnboarding, launchApp } from './app'

test('a terminal that could not open says so in the pane and opens on Retry', async () => {
  let scratch = ''
  const launched = await launchApp(undefined, profile => {
    // A file in place of the chats' folder leaves the shell without a working directory.
    scratch = join(profile, 'workspace', 'scratch')
    mkdirSync(dirname(scratch), { recursive: true })
    writeFileSync(scratch, '')
    return Promise.resolve()
  })
  try {
    const { window, pageErrors } = launched
    await dismissOnboarding(window)
    await expect(window.getByRole('combobox', { name: 'Project', exact: true })).toHaveText('No project')
    const header = window.locator('header[aria-label="Chat header"]')
    await header.getByRole('button', { name: 'Terminal', exact: true }).click()
    const pane = window.locator('[data-terminal-owner="drawer"] [data-terminal-pane="term-1"]')
    await expect(pane.getByRole('alert')).toContainText('The Task checkout is unavailable.')

    rmSync(scratch)
    await pane.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect(pane.getByRole('alert')).toBeHidden()
    await expect(pane.locator('.xterm-rows')).toContainText(/\S/)
    expect(pageErrors).toEqual([])
  } finally {
    await launched.close()
  }
})
