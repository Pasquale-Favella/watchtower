import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

import { expect, test } from '@playwright/test'

import { withDesign } from './open-design'

test('a screen is edited on the canvas, saved and taken back', async () => {
  test.setTimeout(180_000)
  await withDesign(3, async ({ launched, designName }) => {
    const { window } = launched
    const main = window.getByRole('main', { name: 'Design' })
    await main.getByRole('listitem').filter({ hasText: designName }).getByRole('button').click()
    const canvas = main.getByRole('application', { name: 'Canvas' })
    await expect(canvas.locator('img')).toHaveCount(3)
    const screen = canvas.getByRole('button', { name: 'Select Cart 2', exact: true })
    await screen.dblclick()
    const page = canvas.frameLocator('iframe[title="Cart 2"][sandbox="allow-same-origin"]')
    const heading = page.locator('h1')
    const layers = main.getByRole('tree', { name: 'Layers of Cart 2' })
    const layer = (name: string) => layers.getByRole('treeitem', { name, exact: true })
    const saved = main.getByText('Saved', { exact: true })
    const middleOf = async (target: typeof heading) => {
      const { x, y, width, height } = (await target.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 }
      return { x: x + width / 2, y: y + height / 2 }
    }
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await window.mouse.move(from.x, from.y)
      await window.mouse.down()
      await window.mouse.move(to.x, to.y, { steps: 6 })
      await window.mouse.up()
    }
    await expect(heading).toBeVisible()

    // A click selects a layer, a drag puts it elsewhere in the layout, and undo brings it back.
    const at = await middleOf(heading)
    await window.mouse.click(at.x, at.y)
    await expect(layer('Your cart 2')).toHaveAttribute('aria-selected', 'true')
    const button = await middleOf(page.getByText('Go to checkout'))
    await drag(at, { x: button.x, y: button.y + 15 })
    await expect(page.locator('body > *').last()).toHaveText('Your cart 2')
    await window.keyboard.press('Control+z')
    await expect(page.locator('body > *').first()).toHaveText('Your cart 2')

    await window.mouse.dblclick(at.x, at.y)
    await expect(page.locator('[contenteditable]')).toBeFocused()
    await window.keyboard.type('Your basket')
    await window.keyboard.press('Escape')
    await expect(heading).toHaveText('Your basket')

    // A drawn shape is free: it follows the pointer and its handles.
    const corner = (await screen.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 }
    await window.keyboard.press('r')
    await drag({ x: corner.x + 60, y: corner.y + 300 }, { x: corner.x + 160, y: corner.y + 380 })
    const shape = page.locator('[data-name="Rectangle"]')
    const drawn = await middleOf(shape)
    await window.keyboard.down('Control')
    await drag(drawn, { x: drawn.x + 40, y: drawn.y + 60 })
    await window.keyboard.up('Control')
    const moved = await middleOf(shape)
    expect(Math.abs(moved.x - drawn.x - 40)).toBeLessThan(2)
    expect(Math.abs(moved.y - drawn.y - 60)).toBeLessThan(2)

    const width = main.getByRole('textbox', { name: 'Width', exact: true })
    await width.fill('60*2')
    await width.press('Enter')
    await expect(shape).toHaveCSS('width', '120px')
    await main.getByRole('textbox', { name: 'Fill', exact: true }).fill('#0af')
    await window.keyboard.press('Enter')
    await expect(shape).toHaveCSS('background-color', 'rgb(0, 170, 255)')

    await layer('Rectangle').dblclick()
    await window.keyboard.type('Banner')
    await window.keyboard.press('Enter')
    await expect(layer('Banner')).toBeFocused()
    await layer('Banner').getByRole('button', { name: 'Hide' }).click()
    await expect(page.locator('[data-name="Banner"]')).toBeHidden()

    await main.getByRole('tab', { name: 'HTML' }).click()
    await layer('Your basket').click()
    await main.getByRole('textbox', { name: 'HTML of the layer' }).fill('<h1>Checkout</h1>')
    await main.getByRole('button', { name: 'Apply' }).click()
    await expect(heading).toHaveText('Checkout')

    // The stretch of edits is one version, and it is there after the window loads again.
    await expect(saved).toBeVisible()
    await main.getByRole('tab', { name: 'Versions' }).click()
    await expect(main.getByRole('button', { name: /edits by hand/ })).toHaveCount(1)
    await window.reload()
    await screen.dblclick()
    await expect(heading).toHaveText('Checkout')
    await expect(page.locator('[data-name="Banner"]')).toHaveCount(1)
  })
})

test('an edited page with hostile content runs and loads nothing', async () => {
  test.setTimeout(120_000)
  await withDesign(1, async ({ launched, directory, designName }) => {
    const { window } = launched
    const requests: string[] = []
    const elsewhere = createServer((request, response) => {
      requests.push(request.url ?? '')
      response.end()
    })
    await new Promise<void>(resolve => elsewhere.listen(0, '127.0.0.1', resolve))
    const main = window.getByRole('main', { name: 'Design' })
    await main.getByRole('listitem').filter({ hasText: designName }).getByRole('button').click()
    const file = join(directory, 'hostile.html')
    const hostile = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}`
    writeFileSync(
      file,
      `<title>Hostile</title><meta http-equiv="refresh" content="0;url=${hostile}/refresh">
       <link rel="stylesheet" href="${hostile}/style.css"><p id="p">Static</p>
       <img src="${hostile}/x.png" onerror="top.document.title = 'ran'"><svg onload="top.document.title = 'ran'"></svg>
       <iframe srcdoc="<script>top.document.title = 'ran'</script>"></iframe>
       <a href="${hostile}/link" style="display:block">Leave</a>
       <script>top.document.title = 'ran'</script>`,
    )
    await main.locator('input[type=file]').setInputFiles(file)
    const canvas = main.getByRole('application', { name: 'Canvas' })
    const page = canvas.frameLocator('iframe[title="Hostile"][sandbox="allow-same-origin"]')
    await expect(page.locator('#p')).toHaveText('Static')

    // Text is the only thing that takes real clicks in the page, so its links are the way out.
    await main.getByRole('treeitem', { name: 'Leave' }).click()
    const link = (await page.getByText('Leave').boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 }
    await window.mouse.dblclick(link.x + 10, link.y + link.height / 2)
    await window.mouse.click(link.x + 12, link.y + link.height / 2)
    await window.keyboard.press('Escape')
    await expect(page.locator('#p')).toHaveText('Static')

    await main.getByRole('tab', { name: 'HTML' }).click()
    await main
      .getByRole('textbox', { name: 'HTML of the layer' })
      .fill(
        `<div><b>Pasted</b><script>top.document.title = 'ran'</script><img src=x onerror="top.document.title = 'ran'"></div>`,
      )
    await main.getByRole('button', { name: 'Apply' }).click()
    await expect(page.getByText('Pasted')).toBeVisible()
    await expect(main.getByText('Saved', { exact: true })).toBeVisible()
    expect(await window.title()).not.toBe('ran')
    expect(requests).toEqual([])
    elsewhere.close()
  })
})
