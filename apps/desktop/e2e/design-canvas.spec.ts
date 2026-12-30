import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { expect, test } from '@playwright/test'
import { build } from 'vite'

import { dismissOnboarding, launchApp } from './app'
import { switchVertical } from './verticals'

type Launched = Awaited<ReturnType<typeof launchApp>>

/** Opens Design in a new profile that holds one design with this many screens. */
async function withDesign(
  screens: number,
  run: (opened: { launched: Launched; directory: string; designName: string }) => Promise<void>,
) {
  const directory = mkdtempSync(join(resolve('.'), '.watchtower-design-'))
  let launched: Launched | undefined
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
    launched = await launchApp(directory, profile => seed.seedDesign(profile, directory, screens))
    const { window } = launched
    await dismissOnboarding(window)
    await window.setViewportSize({ width: 1440, height: 900 })
    await switchVertical(window, 'Design')
    await run({ launched, directory, designName: seed.DESIGN_NAME })
    expect(launched.pageErrors).toEqual([])
  } finally {
    await launched?.close()
    rmSync(directory, { recursive: true, force: true })
  }
}

test('a design opens on its canvas, keeps versions and runs nothing its screens contain', async () => {
  test.setTimeout(180_000)
  await withDesign(6, async ({ launched, directory, designName }) => {
    const { window } = launched

    const main = window.getByRole('main', { name: 'Design' })
    const card = main.getByRole('listitem').filter({ hasText: designName })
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

    // The first click opens a panel, which must neither move nor cover the screen under the second one.
    await select('Cart 6').dblclick()
    await expect(panelOf('Cart 6')).toBeVisible()
    await expect(canvas.frameLocator('iframe[title="Cart 6"]').getByText('Your cart 6')).toBeVisible()
    await main.getByRole('button', { name: 'Fit all screens' }).click()
    await expect(zoom).toHaveText(fitted)

    // Restoring takes its button away, and the keyboard stays in the panel.
    await select('Cart 1').click()
    await panelOf('Cart 1')
      .getByRole('button', { name: /^First version/ })
      .click()
    await expect(panelOf('Cart 1').getByRole('combobox', { name: 'Status' })).toBeDisabled()
    await panelOf('Cart 1').getByRole('button', { name: 'Restore this version' }).click()
    await expect(panelOf('Cart 1').getByText('Restored version 1')).toBeVisible()
    await window.keyboard.press('Escape')
    await expect(panelOf('Cart 1')).toHaveCount(0)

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

    // A press that starts on a screen and ends beside it is not a click on the background.
    await window.mouse.move(after.x + after.width - 10, after.y + 40)
    await window.mouse.down()
    await window.mouse.move(after.x + after.width + 20, after.y + 40, { steps: 3 })
    await window.mouse.up()
    await expect(panelOf('Cart 2')).toBeVisible()

    await window.keyboard.down('Space')
    await window.mouse.move(after.x + 100, after.y + 100)
    await window.mouse.down()
    await window.mouse.move(after.x + 140, after.y + 100, { steps: 4 })
    await window.mouse.up()
    await window.keyboard.up('Space')
    expect(Math.round((await boxOf('Cart 2')).x - after.x)).toBe(40)

    await window.keyboard.press('Alt+ArrowRight')
    await expect(panelOf('Cart 3')).toBeVisible()
    await window.keyboard.press('Escape')
    await expect(panelOf('Cart 3')).toHaveCount(0)
    const reached = (await zoom.textContent()) ?? ''
    await window.keyboard.press('-')
    await expect(zoom).not.toHaveText(reached)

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

    // Adding and deleting leave the keyboard on the canvas.
    await expect(canvas).toBeFocused()
    await main.getByRole('button', { name: 'Add screen' }).click()
    await window.getByRole('menuitem', { name: /^Desktop/ }).click()
    await panelOf('Screen 2').getByRole('button', { name: 'Delete screen' }).click()
    await window.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()
    await expect(panelOf('Screen 2')).toHaveCount(0)
    await expect(canvas).toBeFocused()

    await window.setViewportSize({ width: 900, height: 700 })
    await main.getByRole('complementary').getByRole('button', { name: 'Screen 1' }).click()
    await expect(select('Screen 1')).toBeInViewport({ ratio: 0.95 })
    expect((await boxOf('Screen 1')).height).toBeGreaterThan(300)
    await window.screenshot({ path: test.info().outputPath('narrow.png') })
    await window.setViewportSize({ width: 1440, height: 900 })

    await window.reload()
    await expect(main.getByRole('button', { name: 'Page 1', exact: true })).toBeVisible()
    await expect(canvas.locator('iframe')).toHaveCount(1)
  })
})
