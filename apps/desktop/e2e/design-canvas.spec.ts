import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { expect, test } from '@playwright/test'
import { build } from 'vite'

import { dismissOnboarding, launchApp } from './app'
import { switchVertical } from './verticals'

test('a design opens on its canvas, keeps versions and runs nothing its screens contain', async () => {
  test.setTimeout(180_000)
  const directory = mkdtempSync(join(resolve('.'), '.watchtower-design-'))
  let launched: Awaited<ReturnType<typeof launchApp>> | undefined
  try {
    await build({
      configFile: false,
      resolve: { alias: { '@': resolve('src') } },
      logLevel: 'error',
      build: {
        ssr: resolve('e2e/fixtures/designs-seed.ts'),
        outDir: join(directory, 'seed'),
        emptyOutDir: true,
        rollupOptions: { output: { format: 'es', entryFileNames: 'seed.mjs' } },
      },
    })
    const seed = (await import(
      pathToFileURL(join(directory, 'seed/seed.mjs')).href
    )) as typeof import('./fixtures/designs-seed')
    launched = await launchApp(directory, profile => seed.seedDesign(profile, directory, 6, 'typical'))
    const { window } = launched
    await dismissOnboarding(window)
    await window.setViewportSize({ width: 1440, height: 900 })
    await switchVertical(window, 'Design')

    const main = window.getByRole('main', { name: 'Design' })
    const card = main.getByRole('listitem').filter({ hasText: seed.DESIGN_NAME })
    await expect(card).toContainText('6 screens')
    await expect(card).toContainText('Draft')
    await window.screenshot({ path: test.info().outputPath('library.png') })
    await card.getByRole('button').click()

    const canvas = main.getByRole('application', { name: 'Canvas' })
    await expect(canvas.getByRole('button', { name: /^Select / })).toHaveCount(6)
    await expect(canvas.locator('img')).toHaveCount(6)
    await window.screenshot({ path: test.info().outputPath('canvas.png') })
    const zoom = main.getByRole('button', { name: /^Zoom \d+%/ })
    const fitted = (await zoom.textContent()) ?? ''
    const select = (name: string) => canvas.getByRole('button', { name: `Select ${name}`, exact: true })
    const panelOf = (name: string) => main.getByRole('complementary', { name: `Screen ${name}`, exact: true })
    const boxOf = async (name: string) => (await select(name).boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 }

    // The first click opens a panel, which must not move the screens under the second one.
    await select('Cart 2').dblclick()
    await expect(panelOf('Cart 2')).toBeVisible()
    await expect(canvas.frameLocator('iframe[title="Cart 2"]').getByText('Your cart 2')).toBeVisible()
    await expect(zoom).not.toHaveText(fitted)

    const before = await boxOf('Cart 2')
    const start = { x: before.x + before.width + 20, y: before.y + before.height / 2 }
    await window.mouse.move(start.x, start.y)
    await window.mouse.down()
    await window.mouse.move(start.x + 60, start.y + 30, { steps: 4 })
    await window.mouse.up()
    const after = await boxOf('Cart 2')
    expect(Math.round(after.x - before.x)).toBe(60)
    expect(Math.round(after.y - before.y)).toBe(30)
    expect(after.width).toBeCloseTo(before.width)
    await expect(panelOf('Cart 2')).toBeVisible()

    await window.keyboard.press('Alt+ArrowRight')
    await expect(panelOf('Cart 3')).toBeVisible()
    await window.keyboard.press('Escape')
    await expect(panelOf('Cart 3')).toHaveCount(0)
    await window.keyboard.press('+')
    await expect(zoom).not.toHaveText(fitted)

    // An imported file with a script, a remote image and a link that would leave the page.
    const file = join(directory, 'hostile.html')
    writeFileSync(
      file,
      `<title>Imported page</title><p id="p">Static</p><img src="http://127.0.0.1:9/x.png">
       <meta http-equiv="refresh" content="0;url=http://127.0.0.1:9/">
       <script>document.getElementById('p').textContent = 'Script ran'; top.document.title = 'Script ran'</script>`,
    )
    await main.locator('input[type=file]').setInputFiles(file)
    const panel = panelOf('Imported page')
    await expect(panel).toBeVisible()
    await expect(select('Imported page')).toBeInViewport({ ratio: 0.95 })
    const imported = canvas.frameLocator('iframe[title="Imported page"]')
    await expect(imported.locator('#p')).toHaveText('Static')
    await expect(panel.getByText('Imported from hostile.html')).toBeVisible()

    await panel.getByRole('combobox', { name: 'Status' }).click()
    await window.getByRole('option', { name: 'Approved', exact: true }).click()
    await expect(canvas.getByText('Approved', { exact: true })).toBeVisible()
    await window.screenshot({ path: test.info().outputPath('screen-panel.png') })

    await main.getByRole('button', { name: 'Add page' }).click()
    await expect(canvas.locator('iframe')).toHaveCount(0)
    await main.getByRole('button', { name: 'Add screen' }).click()
    await window.getByRole('menuitem', { name: /^Phone/ }).click()
    await expect(canvas.locator('iframe')).toHaveCount(1)

    await window.reload()
    await expect(main.getByRole('button', { name: 'Page 1', exact: true })).toBeVisible()
    await expect(canvas.locator('iframe')).toHaveCount(1)
    expect(launched.pageErrors).toEqual([])
  } finally {
    await launched?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
