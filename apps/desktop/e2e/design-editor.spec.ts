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
    try {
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
    } finally {
      elsewhere.close()
    }
  })
})

const CARDS = `<!doctype html><style>body{margin:0;padding:24px;font:16px sans-serif;display:flex;flex-direction:column;gap:16px}
.card{background:#fff;border:1px solid #ccc;padding:16px;height:80px;display:flex;gap:8px;box-sizing:border-box}</style>
<div class="card" id="one"><div><b>One</b></div><div>1</div></div><div class="card" id="two"><div><b>Two</b></div><div>2</div></div><div class="card" id="three"><div><b>Three</b></div><div>3</div></div><p id="note">Note</p>`

test('the work on a screen survives panning, restoring, typing and closing', async () => {
  test.setTimeout(180_000)
  await withDesign(2, async ({ launched, directory, designName }) => {
    const { window } = launched
    const main = window.getByRole('main', { name: 'Design' })
    await main.getByRole('listitem').filter({ hasText: designName }).getByRole('button').click()
    const file = join(directory, 'cards.html')
    writeFileSync(file, CARDS)
    await main.locator('input[type=file]').setInputFiles(file)
    const canvas = main.getByRole('application', { name: 'Canvas' })
    const page = canvas.frameLocator('iframe[title="cards"][sandbox="allow-same-origin"]')
    const boxOf = async (selector: string) =>
      (await page.locator(selector).boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 }
    const clickOn = async (selector: string) => {
      const { x, y, width } = await boxOf(selector)
      await window.mouse.click(x + width - 6, y + 6)
    }
    const order = () => page.locator('body > *').evaluateAll(items => items.map(({ id }) => id))
    const layers = main.getByRole('tree', { name: 'Layers of cards' })
    const chosen = layers.locator('[aria-selected="true"]')
    await expect(page.locator('#one')).toBeVisible()

    // Dropped anywhere on another card, a card goes beside it and never inside.
    for (const part of [0.6, 0.9]) {
      const [from, to] = [await boxOf('#one'), await boxOf('#three')]
      await window.mouse.move(from.x + from.width / 2, from.y + 4)
      await window.mouse.down()
      await window.mouse.move(to.x + to.width / 2, to.y + to.height * part, { steps: 6 })
      await window.mouse.up()
      await expect.poll(order).toEqual(['two', 'three', 'one', 'note'])
      await canvas.press('Control+z')
      await expect.poll(order).toEqual(['one', 'two', 'three', 'note'])
    }

    // Panned out of view after an edit, the screen still takes edits when it is back.
    await clickOn('#two')
    await window.keyboard.press('Control+d')
    await expect(page.locator('.card')).toHaveCount(4)
    const { x, y } = (await canvas.boundingBox()) ?? { x: 0, y: 0 }
    await window.mouse.move(x + 200, y + 200)
    await window.mouse.wheel(0, 6000)
    await expect(canvas.locator('iframe[title="cards"]')).toHaveCount(0)
    await main.getByRole('button', { name: 'Show it' }).click()
    await expect(page.locator('.card')).toHaveCount(4)
    await clickOn('#three')
    await expect(chosen).toHaveCount(1)
    await expect(main.getByRole('textbox', { name: 'Width', exact: true })).toBeVisible()

    // Restored, too.
    await main.getByRole('tab', { name: 'Versions' }).click()
    await expect(main.getByRole('button', { name: /Version 2,/ })).toBeVisible()
    await main.getByRole('button', { name: /Version 1,/ }).click()
    await canvas.press('Delete')
    await expect(window.getByText('This is an older version')).toBeVisible()
    await main.getByRole('button', { name: 'Restore this version' }).click()
    await expect(page.locator('.card')).toHaveCount(3)
    await main.getByRole('tab', { name: 'Style' }).click()
    await clickOn('#two')
    await expect(main.getByRole('textbox', { name: 'Width', exact: true })).toBeVisible()

    // A press beside the text ends the typing, and the keyboard is the canvas's again.
    const note = await boxOf('#note')
    await window.mouse.click(note.x + 10, note.y + note.height / 2)
    await window.mouse.dblclick(note.x + 10, note.y + note.height / 2)
    await expect(page.locator('[contenteditable]')).toBeFocused()
    await window.keyboard.type('Written')
    await clickOn('#one')
    await expect(page.locator('#note')).toHaveText('Written')
    await expect(canvas).toBeFocused()
    await window.keyboard.press('Control+z')
    await expect(page.locator('#note')).toHaveText('Note')

    // Words still being typed are kept when the screen leaves the canvas.
    await window.mouse.click(note.x + 10, note.y + note.height / 2)
    await window.mouse.dblclick(note.x + 10, note.y + note.height / 2)
    await window.keyboard.type('Kept')
    await window.mouse.move(x + 60, y + 60)
    await window.mouse.wheel(0, 6000)
    await main.getByRole('button', { name: 'Show it' }).click()
    await expect(page.locator('#note')).toHaveText('Kept')

    // The HTML panel keeps what cannot be applied, and leaving it does not lose it.
    await main.getByRole('tab', { name: 'HTML' }).click()
    await layers.getByRole('treeitem', { name: 'Kept' }).click()
    const code = main.getByRole('textbox', { name: 'HTML of the layer' })
    await code.fill('just words')
    await expect(main.getByRole('alert')).toBeVisible()
    await code.press('Escape')
    await layers.getByRole('treeitem').first().click()
    await layers.getByRole('treeitem', { name: 'Kept' }).click()
    await expect(code).toHaveValue('just words')

    // An edit made right before the window closes is there when it opens again.
    await layers.getByRole('treeitem', { name: 'Kept' }).press('Delete')
    await window.reload()
    await canvas.getByRole('button', { name: 'Select cards', exact: true }).dblclick()
    await expect(page.locator('#one')).toBeVisible()
    await expect(page.locator('#note')).toHaveCount(0)
  })
})

test('a text typed on a screen that is still opening arrives, and frames hold what is drawn on them', async () => {
  test.setTimeout(120_000)
  await withDesign(3, async ({ launched, designName }) => {
    const { window } = launched
    const main = window.getByRole('main', { name: 'Design' })
    await main.getByRole('listitem').filter({ hasText: designName }).getByRole('button').click()
    const canvas = main.getByRole('application', { name: 'Canvas' })
    await expect(canvas.locator('img')).toHaveCount(3)
    // The menu follows a screen that opens under it.
    await canvas.getByRole('button', { name: 'Select Cart 3', exact: true }).click({ button: 'right' })
    await window.getByRole('menuitem', { name: 'Duplicate' }).and(window.locator(':not([data-disabled])')).waitFor()
    await window.keyboard.press('Escape')

    const screen = canvas.getByRole('button', { name: 'Select Cart 2', exact: true })
    const page = canvas.frameLocator('iframe[title="Cart 2"][sandbox="allow-same-origin"]')
    const { x, y, width, height } = (await screen.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 }
    await canvas.focus()
    await window.keyboard.press('t')
    await window.mouse.click(x + width / 4, y + height * 0.7)
    await window.keyboard.type('Hello world')
    await expect(page.getByText('Hello world')).toBeVisible()
    await window.keyboard.press('Escape')
    await expect(canvas).toBeFocused()

    const draw = async (key: string, from: readonly [number, number], to: readonly [number, number]) => {
      await window.keyboard.press(key)
      await window.mouse.move(x + width * from[0], y + height * from[1])
      await window.mouse.down()
      await window.mouse.move(x + width * to[0], y + height * to[1], { steps: 5 })
      await window.mouse.up()
    }
    await draw('f', [0.1, 0.4], [0.9, 0.65])
    await draw('r', [0.2, 0.45], [0.4, 0.55])
    const held = page.locator('[data-frame] > [data-name="Rectangle"]')
    await expect(held).toHaveCount(1)
    const before = await held.boundingBox()
    await draw('v', [0.3, 0.5], [0.3, 0.85])
    await expect(held).toHaveCount(0)
    const after = await page.locator('body > [data-name="Rectangle"]').boundingBox()
    expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0) - height * 0.35)).toBeLessThan(8)

    // In a narrow window every tool can still be pressed, and the layers are behind a button.
    await window.setViewportSize({ width: 1000, height: 800 })
    await main.getByRole('button', { name: 'Hand', exact: true }).click({ timeout: 5000 })
    await main.getByRole('button', { name: 'Select', exact: true }).click({ timeout: 5000 })
    await main.getByRole('button', { name: 'Layers', exact: true }).click()
    await expect(window.getByRole('tree', { name: 'Layers of Cart 2' })).toBeVisible()
  })
})

const ROWS = `<!doctype html><style>body{margin:0;padding:24px;font:16px sans-serif;display:flex;flex-direction:column;gap:16px}
.card{background:#fff;border:1px solid #ccc;padding:16px;height:80px;box-sizing:border-box}</style>
<div class="card" id="one"><b>One</b><p>1</p></div><div class="card" id="two"><b>Two</b><p>2</p></div><div class="card" id="three"><b>Three</b><p>3</p></div>
<table><tbody><tr id="row"><td>Total</td><td>9</td></tr></tbody></table>
<div id="bar" style="position:fixed;right:40px;bottom:60px;width:30%;height:40px;background:#ddd"></div>`

test('copies land where they are dropped, and keys never reach further than the selected layer', async () => {
  test.setTimeout(120_000)
  await withDesign(1, async ({ launched, directory, designName }) => {
    const { window } = launched
    const main = window.getByRole('main', { name: 'Design' })
    await main.getByRole('listitem').filter({ hasText: designName }).getByRole('button').click()
    const file = join(directory, 'rows.html')
    writeFileSync(file, ROWS)
    await main.locator('input[type=file]').setInputFiles(file)
    const canvas = main.getByRole('application', { name: 'Canvas' })
    const page = canvas.frameLocator('iframe[title="rows"][sandbox="allow-same-origin"]')
    const layers = main.getByRole('tree', { name: 'Layers of rows' })
    const chosen = layers.locator('[aria-selected="true"]')
    const boxOf = async (selector: string) =>
      (await page.locator(selector).first().boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 }
    const words = () => page.locator('.card > b').allTextContents()
    await expect(page.locator('#one')).toBeVisible()

    for (const late of [false, true]) {
      const [from, over, below] = [await boxOf('#one'), await boxOf('#two'), await boxOf('#three')]
      if (!late) await window.keyboard.down('Alt')
      await window.mouse.move(from.x + from.width / 2, from.y + 4)
      await window.mouse.down()
      await window.mouse.move(over.x + over.width / 2, over.y + over.height * 0.8, { steps: 6 })
      if (late) await window.keyboard.down('Alt')
      await window.mouse.move(over.x + over.width / 2 + 2, over.y + over.height * 0.8)
      // The page keeps its layout while the copy moves.
      expect(Math.abs((await boxOf('#three')).y - below.y)).toBeLessThan(1)
      await window.mouse.up()
      await window.keyboard.up('Alt')
      await expect.poll(words).toEqual(['One', 'Two', 'One', 'Three'])
      expect(await page.locator('.card').evaluateAll(cards => cards.map(card => card.getAttribute('style')))).toEqual([
        null,
        null,
        null,
        null,
      ])
      await canvas.press('Control+z')
      await expect.poll(words).toEqual(['One', 'Two', 'Three'])
    }

    // A table row can be pasted beside another.
    await layers.getByRole('treeitem', { name: 'Table' }).click()
    await window.keyboard.press('ArrowRight')
    const code = main.getByRole('textbox', { name: 'HTML of the layer' })
    await main.getByRole('tab', { name: 'HTML' }).click()
    await expect(code).toHaveValue(/<table/)
    await canvas.focus()
    await canvas.press('Enter')
    await canvas.press('Enter')
    await expect(code).toHaveValue(/^<tr/)
    await canvas.press('Control+c')
    await canvas.press('Control+v')
    await expect(page.locator('tr')).toHaveCount(2)
    await main.getByRole('tab', { name: 'Style' }).click()

    // Escape leaves a field and keeps the layer; the keyboard's menu is the layer's.
    const heading = await boxOf('#two')
    await window.mouse.click(heading.x + heading.width - 6, heading.y + 6)
    await expect(chosen).toHaveCount(1)
    await main.getByRole('textbox', { name: 'Width', exact: true }).press('Escape')
    await expect(canvas).toBeFocused()
    await expect(chosen).toHaveCount(1)
    await window.keyboard.press('Shift+F10')
    await expect(window.getByRole('menuitem', { name: 'Paste after' })).toBeVisible()
    await window.keyboard.press('Escape')

    // Deleting a layer twice does not go on to the screen.
    await canvas.focus()
    await window.keyboard.press('Delete')
    await expect.poll(words).toEqual(['One', 'Three'])
    await window.keyboard.press('Delete')
    await expect(window.getByRole('alertdialog').or(window.getByRole('dialog'))).toHaveCount(0)

    // A frame takes in the free layers it is drawn around.
    const { x, y } = await boxOf('table')
    const draw = async (key: string, box: readonly [number, number, number, number]) => {
      await window.keyboard.press(key)
      await window.mouse.move(x + box[0], y + box[1])
      await window.mouse.down()
      await window.mouse.move(x + box[2], y + box[3], { steps: 4 })
      await window.mouse.up()
    }
    await draw('r', [100, 40, 140, 60])
    const drawn = await boxOf('[data-name="Rectangle"]')
    await draw('f', [80, 30, 200, 90])
    await expect(page.locator('[data-frame] > [data-name="Rectangle"]')).toHaveCount(1)
    const held = await boxOf('[data-name="Rectangle"]')
    expect(Math.hypot(held.x - drawn.x, held.y - drawn.y)).toBeLessThan(1.5)

    // Around cards in a layout it is a box in that layout.
    const [first, second] = [await boxOf('#one'), await boxOf('#three')]
    await window.keyboard.press('f')
    await window.mouse.move(first.x - 5, first.y - 5)
    await window.mouse.down()
    await window.mouse.move(second.x + second.width + 5, second.y + second.height + 5, { steps: 4 })
    await window.mouse.up()
    await expect(page.locator('[data-frame] > .card')).toHaveCount(2)
    expect(Math.abs((await boxOf('#three')).y - second.y)).toBeLessThan(1.5)
    await canvas.press('Control+z')
    await expect(page.locator('[data-frame] > .card')).toHaveCount(0)

    // A bar fixed to the screen stays where it is when a frame takes it in.
    const bar = await boxOf('#bar')
    await window.keyboard.press('f')
    await window.mouse.move(bar.x - 8, bar.y - 8)
    await window.mouse.down()
    await window.mouse.move(bar.x + bar.width + 8, bar.y + bar.height + 8, { steps: 4 })
    await window.mouse.up()
    await expect(page.locator('[data-frame] > #bar')).toHaveCount(1)
    const inside = await boxOf('#bar')
    expect(Math.hypot(inside.x - bar.x, inside.y - bar.y)).toBeLessThan(1.5)
    expect(Math.abs(inside.width - bar.width)).toBeLessThan(1.5)

    // HTML that cannot stand in a place is refused, and stays in the field.
    await layers.getByRole('treeitem', { name: 'Table' }).click()
    await main.getByRole('tab', { name: 'HTML' }).click()
    await code.fill('<tr><td>Loose</td></tr>')
    await main.getByRole('button', { name: 'Apply' }).click()
    await expect(main.getByRole('alert')).toBeVisible()
    await expect(code).toHaveValue('<tr><td>Loose</td></tr>')
    await code.fill('<p>See <img alt="A" src="data:,"> and <img alt="B" src="data:,"></p>')
    await main.getByRole('button', { name: 'Apply' }).click()
    await expect(page.locator('p > img')).toHaveCount(2)
    await layers.getByRole('treeitem', { name: 'A', exact: true }).click()
    await layers.getByRole('treeitem', { name: 'B', exact: true }).click({ modifiers: ['Control'] })
    await window.keyboard.press('Control+g')
    await expect(page.locator('p > span[data-name="Group"] > img')).toHaveCount(2)
  })
})

const LAYOUTS = `<!doctype html><style>body{margin:0;padding:20px;box-sizing:border-box;height:844px;display:flex;flex-direction:column;gap:16px;font:16px sans-serif}
.row{display:flex;gap:12px}.card{flex:1}.grid{display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px}.card,.tile{height:50px;background:#ddd}.owned>.card::before{content:"*"}
.turns>div{transition:background-color .2s!important}.tile{animation:in .1s both}@keyframes in{from{opacity:0;transform:translateY(20px)}}.turns>:nth-child(odd){background:#f99}.padded{padding:0 9px;border:1px solid}.middle{display:grid;grid-template-columns:repeat(auto-fit,90px);justify-content:center;gap:10px}.dot{height:20px;background:#ccc}.tabs{justify-content:space-between}
#pay{margin-top:auto;height:48px}.free{position:absolute;top:600px;height:30px;background:#bbb}</style>
<div class="row"><div class="card" id="r1"></div><div class="card" id="r2"></div><div class="card" id="r3"></div></div>
<div class="row owned"><div class="card" id="o1"></div><div class="card" id="o2"></div><div class="card" id="o3"></div></div>
<div class="row turns"><div class="card" id="t1"></div><div class="card" id="t2"></div><div class="card" id="t3"></div></div>
<div class="grid"><div class="tile" style="grid-column:span 2" id="g1"></div><div class="tile" id="g2"></div><div class="tile" id="g3"></div><div class="tile" id="g4"></div><div class="tile" id="g5"></div></div>
<div class="middle"><b class="dot" id="m1"></b><b class="dot" id="m2"></b><b class="dot" id="m3"></b></div>
<div class="row tabs"><p id="p1">Home</p><p id="p2">Find</p><p id="p3">Me</p></div>
<div class="row"><div class="card padded" id="d1"></div><div class="card padded" id="d2"></div><div class="card padded" id="d3"></div></div>
<div class="free" id="f1" style="left:40px;width:25%"></div><div class="free" id="f2" style="position:fixed;left:500px;width:90px"></div>
<div id="pay" style="background:#ccc">Pay</div>`

test('frames and groups leave every layer of a layout where it is', async () => {
  test.setTimeout(120_000)
  await withDesign(1, async ({ launched, directory, designName }) => {
    const { window } = launched
    const main = window.getByRole('main', { name: 'Design' })
    await main.getByRole('listitem').filter({ hasText: designName }).getByRole('button').click()
    const file = join(directory, 'layouts.html')
    writeFileSync(file, LAYOUTS)
    await main.locator('input[type=file]').setInputFiles(file)
    const canvas = main.getByRole('application', { name: 'Canvas' })
    const page = canvas.frameLocator('iframe[title="layouts"][sandbox="allow-same-origin"]')
    await expect(page.locator('#pay')).toBeVisible()
    const places = async () => {
      const found = await page.locator('[id]').evaluateAll(items =>
        items.map(item => {
          const { x, y, width, height } = item.getBoundingClientRect()
          return [item.id, ...[x, y, width, height].map(Math.round)].join(' ')
        }),
      )
      return found.sort()
    }
    await page
      .locator('body')
      .evaluate(body => Promise.all(body.getAnimations({ subtree: true }).map(({ finished }) => finished)))
    const before = await places()
    for (const [from, to, holds] of [
      ['#r1', '#r2', 2],
      ['#r1', '#r3', 3],
      ['#g1', '#g2', 2],
      ['#g3', '#g5', 3],
      ['#p1', '#p2', 2],
      ['#d1', '#d2', 2],
      ['#m2', '#m3', 2],
      // Their style comes from their row or their place in it, so the frame only lies over them.
      ['#o1', '#o2', 0],
      ['#t1', '#t2', 0],
      ['#pay', '#pay', 1],
      ['#f1', '#f2', 2],
    ] as const) {
      const [start, end] = [await page.locator(from).boundingBox(), await page.locator(to).boundingBox()]
      if (!start || !end) throw new Error('Not on the canvas')
      await canvas.focus()
      await window.keyboard.press('f')
      await window.mouse.move(start.x - 3, start.y - 3)
      await window.mouse.down()
      await window.mouse.move(end.x + end.width + 3, end.y + end.height + 3, { steps: 4 })
      await window.mouse.up()
      await expect(page.locator('[data-frame]')).toHaveCount(1)
      await expect(page.locator('[data-frame] [id]'), `${from} to ${to}`).toHaveCount(holds)
      await expect.poll(places, `${from} to ${to}`).toEqual(before)
      await canvas.press('Control+z')
      await expect(page.locator('[data-frame]')).toHaveCount(0)
    }
    const layers = main.getByRole('tree', { name: 'Layers of layouts' })
    const notice = window.getByText('Grouping changed how these layers look')
    const group = async (...ids: readonly string[]) => {
      await canvas.press('Escape')
      await canvas.press('Escape')
      await window.keyboard.down('Control')
      for (const [index, id] of ids.entries()) {
        const box = await page.locator(id).boundingBox()
        if (!box) throw new Error('Not on the canvas')
        if (index === 1) await window.keyboard.down('Shift')
        await window.mouse.click(box.x + 5, box.y + 5)
      }
      await window.keyboard.up('Shift')
      await window.keyboard.up('Control')
      await expect(layers.locator('[aria-selected="true"]')).toHaveCount(ids.length)
      await canvas.press('Control+g')
    }
    for (const [ids, exact] of [
      [['#f1', '#f2'], true],
      [['#g1', '#g2'], true],
      [['#p1', '#p2'], true],
      [['#p1', '#p2', '#p3'], true],
      [['#d1', '#d2'], true],
      [['#m2', '#m3'], true],
      [['#o1', '#o2'], false],
    ] as const) {
      await group(...ids)
      await expect(page.locator('[data-name="Group"] > [id]'), ids.join()).toHaveCount(ids.length)
      await expect.poll(places, ids.join()).toEqual(before)
      await expect(notice).toHaveCount(exact ? 0 : 1)
      await canvas.press('Control+z')
      await expect(page.locator('[data-name="Group"]')).toHaveCount(0)
      await expect(notice).toHaveCount(0)
    }
    await group('#g3', '#g4', '#g5')
    await group('#g4', '#g5')
    await expect(page.locator('[data-name="Group"] > [data-name="Group"] > [id]')).toHaveCount(2)
    await expect.poll(places).toEqual(before)
  })
})
