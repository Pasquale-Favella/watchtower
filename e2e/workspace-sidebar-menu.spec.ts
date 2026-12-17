import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { expect, type Page, test } from '@playwright/test'
import { build } from 'vite'

import { dismissOnboarding, launchApp } from './app'
import { switchVertical } from './verticals'

/** Records what the renderer writes to the clipboard, whether or not the native clipboard is readable here. */
async function recordClipboardWrites(window: Page): Promise<void> {
  await window.evaluate(() => {
    const original = navigator.clipboard.writeText.bind(navigator.clipboard)
    navigator.clipboard.writeText = async text => {
      Reflect.set(globalThis, 'clipboardWrite', text)
      await original(text).catch(() => undefined)
    }
  })
}

const clipboardWrite = (window: Page) => window.evaluate(() => Reflect.get(globalThis, 'clipboardWrite') as unknown)

test('a chat card context menu copies the chat link and id, renames from the keyboard and archives', async () => {
  const directory = mkdtempSync(join(resolve('.'), '.watchtower-sidebar-menu-'))
  let launched: Awaited<ReturnType<typeof launchApp>> | undefined
  try {
    await build({
      configFile: false,
      resolve: { alias: { '@': resolve('src') } },
      logLevel: 'error',
      build: {
        ssr: resolve('e2e/fixtures/workspace-sidebar-menu-seed.ts'),
        outDir: join(directory, 'seed'),
        emptyOutDir: true,
        rollupOptions: { output: { format: 'es', entryFileNames: 'seed.mjs' } },
      },
    })
    const seed = (await import(
      pathToFileURL(join(directory, 'seed/seed.mjs')).href
    )) as typeof import('./fixtures/workspace-sidebar-menu-seed')
    launched = await launchApp(directory, profile => seed.seedSidebarMenu(profile, directory))
    await dismissOnboarding(launched.window)
    const { window } = launched
    await switchVertical(window, 'Workspace')
    await recordClipboardWrites(window)

    const sidebar = window.getByRole('region', { name: 'Chats', exact: true })
    const planRow = sidebar.getByRole('button', { name: /^Plan the sidebar menu, Menu fixture,/ })
    const reviewRow = sidebar.getByRole('button', { name: /^Review the menu copy, Menu fixture,/ })
    await expect(planRow).toBeVisible()
    // Copying the link lives in the context menu, not in a hover button.
    await planRow.hover()
    await expect(sidebar.getByRole('button', { name: /^Copy link to chat/ })).toHaveCount(0)

    // Right-click: Copy link writes the chat token that a composer turns into a chat chip.
    await planRow.click({ button: 'right' })
    const menu = window.getByRole('menu', { name: 'Chat actions for Plan the sidebar menu', exact: true })
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem')).toHaveText(['Rename…F2', 'Copy link', 'Copy other', 'Archive'])
    await menu.getByRole('menuitem', { name: 'Copy link', exact: true }).click()
    await expect(menu).toBeHidden()
    await expect.poll(() => clipboardWrite(window)).toBe('[Plan the sidebar menu](watchtower-chat://menu-task-plan) ')
    await expect(window.getByText('Chat link copied', { exact: true })).toBeVisible()

    // Pasted into another chat's composer, the link becomes a chat chip.
    await reviewRow.click()
    const prompt = window
      .getByRole('region', { name: 'Conversation composer' })
      .getByRole('textbox', { name: 'Prompt', exact: true })
    await expect(prompt).toBeVisible()
    await prompt.click()
    const copiedLink = String(await clipboardWrite(window))
    await prompt.evaluate((input, text) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', text)
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    }, copiedLink)
    await expect(prompt.locator('[data-composer-reference]')).toContainText('Plan the sidebar menu')

    // The submenu copies the raw chat id.
    await planRow.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: 'Copy other', exact: true }).hover()
    await window.getByRole('menuitem', { name: 'Chat ID', exact: true }).click()
    await expect.poll(() => clipboardWrite(window)).toBe('menu-task-plan')

    // Shift+F10 opens the same menu on the focused card; Rename… is reachable without a pointer.
    await planRow.focus()
    await window.keyboard.press('Shift+F10')
    await expect(menu).toBeVisible()
    await window.keyboard.press('ArrowDown')
    await expect(menu.getByRole('menuitem', { name: /^Rename…/ })).toBeFocused()
    await window.keyboard.press('Enter')
    const renameInput = sidebar.getByRole('textbox', { name: 'Rename chat Plan the sidebar menu', exact: true })
    await expect(renameInput).toBeFocused()
    await renameInput.fill('Ship the sidebar menu')
    await renameInput.press('Enter')
    const shippedRow = sidebar.getByRole('button', { name: /^Ship the sidebar menu, Menu fixture,/ })
    await expect(shippedRow).toBeVisible()

    // F2 on a focused card starts renaming too; Escape leaves the title as it was.
    await reviewRow.focus()
    await window.keyboard.press('F2')
    const reviewRename = sidebar.getByRole('textbox', { name: 'Rename chat Review the menu copy', exact: true })
    await expect(reviewRename).toBeFocused()
    await reviewRename.press('Escape')
    await expect(reviewRow).toBeVisible()

    // Archive moves the chat to the Archived section, where the menu offers Unarchive.
    await shippedRow.click({ button: 'right' })
    const shippedMenu = window.getByRole('menu', { name: 'Chat actions for Ship the sidebar menu', exact: true })
    await shippedMenu.getByRole('menuitem', { name: 'Archive', exact: true }).click()
    const archived = sidebar.getByRole('button', { name: /^(Expand|Collapse) Archived, 1 loaded$/ })
    await expect(archived).toBeVisible()
    if ((await archived.getAttribute('aria-expanded')) === 'false') await archived.click()
    await shippedRow.click({ button: 'right' })
    await shippedMenu.getByRole('menuitem', { name: 'Unarchive', exact: true }).click()
    await expect(archived).toHaveCount(0)

    expect(launched.pageErrors).toEqual([])
    await launched.close()
    launched = undefined
  } finally {
    await launched?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
