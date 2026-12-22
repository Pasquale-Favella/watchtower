import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { expect, type Page, test } from '@playwright/test'
import { build } from 'vite'

import { dismissOnboarding, launchApp } from './app'
import { switchVertical } from './verticals'

const sidebarWidth = async (window: Page) =>
  Math.round((await window.locator('[data-slot="sidebar-container"]').boundingBox())?.width ?? 0)

test('the chat list leads with ready chats, pages through many and resizes', async () => {
  test.setTimeout(180_000)
  const directory = mkdtempSync(join(resolve('.'), '.watchtower-sidebar-chats-'))
  let launched: Awaited<ReturnType<typeof launchApp>> | undefined
  try {
    await build({
      configFile: false,
      resolve: { alias: { '@': resolve('src') } },
      logLevel: 'error',
      build: {
        ssr: resolve('e2e/fixtures/workspace-sidebar-chats-seed.ts'),
        outDir: join(directory, 'seed'),
        emptyOutDir: true,
        rollupOptions: { output: { format: 'es', entryFileNames: 'seed.mjs' } },
      },
    })
    const seed = (await import(
      pathToFileURL(join(directory, 'seed/seed.mjs')).href
    )) as typeof import('./fixtures/workspace-sidebar-chats-seed')
    launched = await launchApp(directory, profile => seed.seedSidebarChats(profile, directory))
    await dismissOnboarding(launched.window)
    const { window } = launched
    await window.setViewportSize({ width: 1280, height: 800 })
    await switchVertical(window, 'Workspace')

    const sidebar = window.getByRole('region', { name: 'Chats', exact: true })
    const groups = sidebar.getByRole('region')
    const attention = sidebar.getByRole('button', { name: 'Collapse Needs attention, 1 loaded', exact: true })
    const ready = sidebar.getByRole('region', { name: /^Ready, / })
    const readyRows = ready.getByRole('listitem')

    await expect(attention).toBeVisible()
    await expect(groups.nth(0)).toHaveAccessibleName(/^Needs attention, /)
    await expect(groups.nth(1)).toHaveAccessibleName(/^Ready, /)
    await expect(sidebar.getByRole('button', { name: /^(Expand|Collapse) Ready/ })).toHaveCount(0)
    await expect(readyRows).toHaveCount(10)
    await expect(readyRows.first()).toContainText(`Ready chat ${seed.READY_CHATS}`)
    const attentionRow = sidebar.getByRole('button', { name: new RegExp(`^${seed.ATTENTION_CHAT}, `) })
    const cardHeight = (await readyRows.first().boundingBox())?.height ?? 0
    expect((await attentionRow.boundingBox())?.height ?? cardHeight).toBeLessThan(cardHeight)
    await window.screenshot({ path: test.info().outputPath('sidebar-chats.png') })

    const showMore = ready.getByRole('button', { name: 'Show more Ready chats', exact: true })
    await showMore.click()
    await expect(readyRows).toHaveCount(28)
    await showMore.click()
    await expect(readyRows).toHaveCount(50)
    const older = ready.getByRole('button', { name: /^Ready chat 250, / })
    await older.click()
    await ready.getByRole('button', { name: 'Show less Ready chats', exact: true }).click()
    await expect(readyRows).toHaveCount(11)
    await expect(older).toHaveAttribute('aria-current', 'page')

    while ((await showMore.count()) > 0) {
      const before = await readyRows.count()
      await showMore.click()
      await expect.poll(async () => (await readyRows.count()) > before || (await showMore.count()) === 0).toBe(true)
    }
    await expect(readyRows).toHaveCount(seed.READY_CHATS)
    const searchBox = sidebar.getByRole('searchbox', { name: 'Search loaded chats', exact: true })

    const archived = sidebar.getByRole('button', { name: /^(Expand|Collapse) Archived, 13 loaded$/ })
    await expect(archived).toHaveAttribute('aria-expanded', 'false')
    await searchBox.fill('Old chat 3')
    await expect(sidebar.getByRole('button', { name: /^Old chat 3, / })).toBeVisible()
    await searchBox.fill('')
    await expect(sidebar.getByRole('button', { name: /^Old chat 3, / })).toHaveCount(0)

    const edge = window.getByRole('separator', { name: 'Resize Sidebar', exact: true })
    const defaultWidth = await sidebarWidth(window)
    const box = await edge.boundingBox()
    if (!box) throw new Error('The sidebar edge has no box.')
    const x = box.x + box.width / 2
    await window.mouse.move(x, 400)
    await window.mouse.down()
    await window.mouse.move(x + 40, 400, { steps: 4 })
    expect(await sidebarWidth(window)).toBe(defaultWidth + 40)
    await window.mouse.up()
    await expect(edge).toHaveAttribute('aria-valuenow', String(defaultWidth + 40))
    expect(await sidebarWidth(window)).toBe(defaultWidth + 40)
    expect(await window.evaluate(() => getSelection()?.toString() ?? '')).toBe('')
    await edge.dblclick()
    await expect.poll(() => sidebarWidth(window)).toBe(defaultWidth)
    await edge.focus()
    await window.keyboard.press('ArrowRight')
    await expect.poll(() => sidebarWidth(window)).toBe(defaultWidth + 16)

    const provider = window.locator('[data-slot="sidebar"][data-state]').first()
    await edge.click()
    await expect(provider).toHaveAttribute('data-state', 'collapsed')
    await expect.poll(() => sidebarWidth(window)).toBeLessThan(60)
    await window.screenshot({ path: test.info().outputPath('sidebar-collapsed.png') })
    await window.locator('[data-slot="sidebar-rail"]').click()
    await expect(provider).toHaveAttribute('data-state', 'expanded')
    await edge.focus()
    await window.keyboard.press('End')
    await expect.poll(() => sidebarWidth(window)).toBe(480)
    await window.setViewportSize({ width: 1100, height: 700 })
    const panelToggle = window
      .locator('header[aria-label="Chat header"]')
      .getByRole('button', { name: 'Right panel', exact: true })
    await panelToggle.click()
    await expect.poll(() => sidebarWidth(window)).toBe(240)
    await panelToggle.click()
    await expect.poll(() => sidebarWidth(window)).toBe(480)
    await window.setViewportSize({ width: 800, height: 700 })
    await expect.poll(() => sidebarWidth(window)).toBe(320)
    await window.screenshot({ path: test.info().outputPath('sidebar-narrow-window.png') })
    await window.setViewportSize({ width: 1280, height: 800 })

    await archived.click()
    await expect(archived).toHaveAttribute('aria-expanded', 'true')
    await window.reload()
    await switchVertical(window, 'Workspace')
    await expect(sidebar.getByRole('button', { name: /^Collapse Archived, / })).toBeVisible()
    await expect(sidebar.locator('[aria-current="page"]')).toBeVisible()
    await expect.poll(() => sidebarWidth(window)).toBe(480)
    await window.screenshot({ path: test.info().outputPath('sidebar-wide.png') })

    expect(launched.pageErrors).toEqual([])
    await launched.close()
    launched = undefined
  } finally {
    await launched?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
