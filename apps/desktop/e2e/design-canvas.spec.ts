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
    // Selecting opens the screen's panel, which narrows the canvas.
    await canvas.getByRole('button', { name: 'Select Cart 1' }).click()
    await expect(main.getByRole('complementary', { name: 'Screen Cart 1' })).toBeVisible()
    const fitted = await zoom.textContent()
    await canvas.getByRole('button', { name: 'Select Cart 1' }).dblclick()
    await expect(canvas.frameLocator('iframe[title="Cart 1"]').getByText('Your cart 1')).toBeVisible()
    await expect(zoom).not.toHaveText(fitted ?? '')
    await main.getByRole('button', { name: 'Fit all screens' }).click()
    await expect(zoom).toHaveText(fitted ?? '')

    await canvas.hover()
    await window.keyboard.down('Control')
    await window.mouse.wheel(0, -400)
    await window.keyboard.up('Control')
    await expect(zoom).not.toHaveText(fitted ?? '')
    await main.getByRole('button', { name: 'Fit all screens' }).click()
    await expect(zoom).toHaveText(fitted ?? '')

    // An imported file with a script, a remote image and a link that would leave the page.
    const file = join(directory, 'hostile.html')
    writeFileSync(
      file,
      `<title>Imported page</title><p id="p">Static</p><img src="http://127.0.0.1:9/x.png">
       <meta http-equiv="refresh" content="0;url=http://127.0.0.1:9/">
       <script>document.getElementById('p').textContent = 'Script ran'; top.document.title = 'Script ran'</script>`,
    )
    await main.locator('input[type=file]').setInputFiles(file)
    const panel = main.getByRole('complementary', { name: 'Screen Imported page' })
    await expect(panel).toBeVisible()
    await main.getByRole('button', { name: 'Fit all screens' }).click()
    await canvas.getByRole('button', { name: 'Select Imported page' }).dblclick()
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
