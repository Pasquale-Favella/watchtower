import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { expect, test } from '@playwright/test'

import { dismissOnboarding, launchApp } from './app'
import { switchVertical } from './verticals'

// Not SQLite's 16-byte header, so the ledger worker reports the file as damaged at boot.
const garbage = 'this is not a sqlite database\n'.repeat(256)

/**
 * Degraded mode: a damaged ledger.db no longer stops the app. The shell opens, Workspace works, the ledger screens show
 * the damaged-ledger state, and "Rebuild from sessions" moves the file aside and brings the analytics back.
 *
 * Uses `launchApp` directly (not `withApp`): the profile must be corrupted before launch and read before `close()`
 * removes it.
 */
test('a damaged ledger opens in degraded mode and rebuilds from the session files', async () => {
  const { app, window, pageErrors, close } = await launchApp(undefined, profile =>
    writeFile(join(profile, 'ledger.db'), garbage),
  )
  try {
    const userDataDir = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'))
    await dismissOnboarding(window)

    await switchVertical(window, 'Analytics')
    const damaged = window.locator('[data-slot="damaged-ledger"]').first()
    await expect(damaged.getByText('Damaged ledger', { exact: true })).toBeVisible()
    await expect(damaged.getByText(join(userDataDir, 'ledger.db'), { exact: true })).toBeVisible()

    await switchVertical(window, 'Workspace')
    await expect(window.getByRole('main', { name: 'Agent workspace' })).toBeVisible()
    await expect(window.getByRole('button', { name: 'Add project', exact: true })).toBeVisible()

    await switchVertical(window, 'Analytics')
    await damaged.getByRole('button', { name: 'Rebuild from sessions', exact: true }).click()
    const confirm = window.getByRole('alertdialog', { name: 'Rebuild the ledger from your sessions?' })
    await expect(confirm.getByText('Model aliases', { exact: true })).toBeVisible()
    await confirm.getByRole('button', { name: 'Rebuild', exact: true }).click()

    await expect(window.getByText('Total spend', { exact: true })).toBeVisible({ timeout: 120_000 })
    await expect(window.locator('[data-slot="damaged-ledger"]')).toHaveCount(0)
    const backups = readdirSync(userDataDir).filter(name => /^ledger\.db\.damaged-\d{8}T\d{6}Z$/.test(name))
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(userDataDir, backups[0] ?? ''), 'utf8')).toBe(garbage)
    expect(existsSync(join(userDataDir, 'ledger.db'))).toBe(true)
    expect(pageErrors).toEqual([])
  } finally {
    await close()
  }
})
