import { resolve } from 'node:path'

import { expect, test } from '@playwright/test'

import { withDesign } from './open-design'

test('tokens are shared by the designs of a project, and a screen keeps those it was given', async () => {
  test.setTimeout(180_000)
  await withDesign(1, async ({ launched, designName }) => {
    const { window } = launched
    const main = window.getByRole('main', { name: 'Design' })
    const openShared = () => window.getByRole('button', { name: 'Components and tokens' }).click()
    const tokens = main.getByRole('complementary', { name: 'Tokens' })
    const add = async (button: string, name: string) => {
      await tokens.getByRole('button', { name: button }).click()
      await window.getByPlaceholder(/./).last().fill(name)
      await window.keyboard.press('Enter')
    }

    await openShared()
    await add('Add a color', 'Ink Soft')
    await tokens.getByRole('textbox', { name: 'ink-soft', exact: true }).fill('00aa00')
    await window.keyboard.press('Enter')
    await add('Add a size', 'gap')
    await add('Add a theme', 'dark')
    await expect(tokens.getByText('as in light')).toHaveCount(2)
    await tokens.getByRole('textbox', { name: 'ink-soft', exact: true }).fill('ff0000')
    await window.keyboard.press('Enter')
    await expect(tokens.getByText('as in light')).toHaveCount(1)
    await window.screenshot({ path: test.info().outputPath('tokens.png') })

    const gap = tokens.getByRole('textbox', { name: 'gap', exact: true })
    await gap.fill('wide')
    await window.keyboard.press('Enter')
    await expect(gap).toHaveValue('16px')
    await gap.fill('2rem')
    await window.keyboard.press('Enter')
    await expect(gap).toHaveValue('2rem')
    await tokens.getByRole('button', { name: 'Actions for gap' }).click()
    await window.getByRole('menuitem', { name: 'Delete' }).click()
    await expect(gap).toHaveCount(0)
    await window.getByRole('button', { name: 'Undo' }).click()
    await expect(gap).toHaveValue('2rem')
    await window.keyboard.press('ControlOrMeta+z')
    await expect(gap).toHaveValue('16px')
    for (const value of ['20', '30', '40']) {
      await gap.fill(value)
      await window.keyboard.press('Enter')
    }
    for (let count = 0; count < 3; count += 1) await window.keyboard.press('ControlOrMeta+z')
    await expect(gap).toHaveValue('16px')

    await main.page().getByRole('navigation', { name: 'Designs' }).getByRole('button', { name: designName }).click()
    const canvas = main.getByRole('application', { name: 'Canvas' })
    await canvas.getByRole('button', { name: 'Select Cart 1', exact: true }).dblclick()
    const page = canvas.frameLocator('iframe[sandbox="allow-same-origin"]')
    const title = page.getByText('Your cart 1')
    await expect(title).toBeVisible()
    const box = await title.boundingBox()
    if (!box) throw new Error('No title')
    await window.mouse.dblclick(box.x + 20, box.y + box.height / 2)
    const panel = main.getByRole('complementary', { name: 'Screen Cart 1', exact: true })
    await panel.getByRole('button', { name: 'Pick text color' }).click()
    await window.getByRole('button', { name: 'ink-soft' }).click()
    await expect(title).toHaveCSS('color', 'rgb(0, 170, 0)')
    await window.screenshot({ path: test.info().outputPath('token-in-use.png') })
    await window.keyboard.press('Escape')
    await expect(main.getByText('Saved', { exact: true })).toBeVisible()

    // A new value reaches the screen only when the user says so, and a new token is no reason to ask.
    await openShared()
    const notice = main.getByText('1 screen in 1 design shows older components or tokens.')
    await add('Add a color', 'other')
    await expect(tokens.getByText('other', { exact: true })).toBeVisible()
    await expect(notice).toHaveCount(0)
    await tokens.getByRole('textbox', { name: 'ink-soft', exact: true }).fill('0000ff')
    await window.keyboard.press('Enter')
    await expect(notice).toBeVisible()
    await main.getByRole('button', { name: 'See the difference' }).click()
    const dialog = window.getByRole('dialog', { name: 'Update screens' })
    const colorIn = (title: string) => dialog.frameLocator(`iframe[title="${title}: Cart 1"]`).getByText('Your cart 1')
    await expect(colorIn('Now')).toHaveCSS('color', 'rgb(0, 170, 0)')
    await expect(colorIn('Updated')).toHaveCSS('color', 'rgb(0, 0, 255)')
    await window.screenshot({ path: test.info().outputPath('difference.png') })
    await dialog.getByRole('button', { name: 'Update 1 screen' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(notice).toHaveCount(0)
  })
})

test('a component made of a layer is inserted, given a variant and updated from one of its copies', async () => {
  test.setTimeout(180_000)
  await withDesign(1, async ({ launched, designName }) => {
    const { window } = launched
    const main = window.getByRole('main', { name: 'Design' })
    const shot = (name: string) => window.screenshot({ path: test.info().outputPath(`${name}.png`) })
    await main.getByRole('listitem').filter({ hasText: designName }).getByRole('button').click()
    const canvas = main.getByRole('application', { name: 'Canvas' })
    await canvas.getByRole('button', { name: 'Select Cart 1', exact: true }).dblclick()
    const page = canvas.frameLocator('iframe[sandbox="allow-same-origin"]')
    const copies = page.locator('[data-component]')
    const panel = main.getByRole('complementary', { name: 'Screen Cart 1', exact: true })
    const component = panel.getByRole('region', { name: 'Component' })
    const layers = main.getByRole('tree', { name: 'Layers of Cart 1' })
    const type = async (name: string) => {
      await window.getByRole('dialog').getByRole('textbox').fill(name)
      await window.keyboard.press('Enter')
    }

    const pay = page.locator('a')
    const look = () =>
      pay.first().evaluate(element => {
        const { backgroundColor, color, padding, borderRadius, width, font } = getComputedStyle(element)
        return { backgroundColor, color, padding, borderRadius, width, font }
      })
    await layers.getByRole('treeitem', { name: 'Go to checkout' }).click()
    const before = await look()
    await panel.getByRole('button', { name: 'Make component' }).click()
    await type('Button')
    await expect(copies).toHaveCount(1)
    expect(await look()).toEqual(before)
    await expect(component).toContainText('Button')

    await main.getByRole('button', { name: 'Insert a component' }).click()
    await expect(window.getByRole('dialog').locator('iframe')).toHaveCSS('opacity', '1')
    await shot('insert')
    await window.getByRole('dialog').getByRole('button', { name: 'Button' }).click()
    await expect(copies).toHaveCount(2)
    await expect(copies.nth(1)).toHaveCSS('background-color', before.backgroundColor)

    // A new variant looks as before until the copy that shows it is changed and handed back.
    await component.getByRole('button', { name: 'Add a variant' }).click()
    await type('tone')
    await type('quiet')
    await expect(component.getByRole('combobox', { name: 'tone' })).toContainText('quiet')
    await panel.getByRole('textbox', { name: 'Fill', exact: true }).fill('112233')
    await window.keyboard.press('Enter')
    await component.getByRole('button', { name: 'Update component' }).click()
    await expect(component.getByText('Changed here only')).toHaveCount(0)
    await expect(window.getByText('Updated Button')).toBeVisible()
    await expect(window.getByText('the old one')).toHaveCount(0)
    await expect(copies.nth(1)).toHaveCSS('background-color', 'rgb(17, 34, 51)')
    await expect(copies.nth(0)).toHaveCSS('background-color', before.backgroundColor)
    await shot('variant')
    await component.getByRole('combobox', { name: 'tone' }).click()
    await window.getByRole('option', { name: 'default' }).click()
    await expect(copies.nth(1)).toHaveCSS('background-color', before.backgroundColor)

    // Names change for every copy at once, without a new revision.
    const onProperty = async (item: string) => {
      await component.getByRole('button', { name: /^Actions for/ }).click()
      await window.getByRole('menuitem', { name: item, exact: true }).click()
    }
    await onProperty('Rename “tone”')
    await type('Mood of it')
    await expect(component.getByRole('combobox', { name: 'Mood of it' })).toBeVisible()
    await window.getByRole('button', { name: 'Undo', exact: true }).last().click()
    await expect(component.getByRole('combobox', { name: 'tone' })).toBeVisible()
    await onProperty('Rename “tone”')
    await type('mood')
    await expect(component.getByRole('combobox', { name: 'mood' })).toBeVisible()
    await expect(component.getByText('The component has changed')).toHaveCount(0)
    await component.getByRole('combobox', { name: 'mood' }).click()
    await window.getByRole('option', { name: 'quiet' }).click()
    await expect(copies.nth(1)).toHaveCSS('background-color', 'rgb(17, 34, 51)')
    await onProperty('Delete “quiet”')
    await window.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(copies.nth(1)).toHaveCSS('background-color', before.backgroundColor)
    await expect(component.getByText('Changed here only')).toHaveCount(0)
    await window.getByRole('button', { name: 'Undo', exact: true }).last().click()
    await expect(copies.nth(1)).toHaveCSS('background-color', 'rgb(17, 34, 51)')
    await expect(component.getByRole('combobox', { name: 'mood' })).toContainText('quiet')
    await component.getByRole('combobox', { name: 'mood' }).click()
    await window.getByRole('option', { name: 'default' }).click()
    await expect(copies.nth(1)).toHaveCSS('background-color', before.backgroundColor)

    // The menu goes away with what it did, and the keyboard still reaches the canvas.
    await component.getByRole('button', { name: 'Component actions' }).click()
    await window.getByRole('menuitem', { name: 'Detach from the component' }).click()
    await expect(copies).toHaveCount(1)
    await expect(component).toHaveCount(0)
    await panel.getByRole('button', { name: 'Make component' }).click()
    await type('Second')
    await expect(component).toContainText('Second')
    await expect(copies.nth(1)).toHaveCSS('background-color', before.backgroundColor)
    await expect(copies.nth(1)).toHaveCSS('border-radius', before.borderRadius)
    await window.keyboard.press('ControlOrMeta+z')
    await expect(copies).toHaveCount(1)
    await window.keyboard.press('ControlOrMeta+z')
    await expect(copies).toHaveCount(2)

    await window.getByRole('button', { name: 'Components and tokens' }).click()
    await expect(main.getByRole('region', { name: 'Components' }).getByText('2 uses')).toBeVisible()
    await shot('components')
  })
})

test('fonts and images are kept as files that every view of a screen can load', async () => {
  test.setTimeout(180_000)
  await withDesign(1, async ({ launched, designName }) => {
    const { window } = launched
    const main = window.getByRole('main', { name: 'Design' })
    const shot = (name: string) => window.screenshot({ path: test.info().outputPath(`${name}.png`) })
    const pick = async (open: () => Promise<void>, files: string | string[]) => {
      const chooser = window.waitForEvent('filechooser')
      await open()
      await (await chooser).setFiles(files)
    }
    const fonts = resolve('node_modules/katex/dist/fonts')

    await window.getByRole('button', { name: 'Components and tokens' }).click()
    const tokens = main.getByRole('complementary', { name: 'Tokens' })
    await pick(
      () => tokens.getByRole('button', { name: 'Add font files' }).click(),
      ['KaTeX_Fraktur-Regular.woff2', 'KaTeX_Fraktur-Bold.woff2']
        .map(name => `${fonts}/${name}`)
        .concat('package.json'),
    )
    await expect(window.getByText("Couldn't add package.json")).toBeVisible()
    await expect(tokens.getByText('2 styles')).toBeVisible()
    await shot('font-files')

    await window.getByRole('navigation', { name: 'Designs' }).getByRole('button', { name: designName }).click()
    const canvas = main.getByRole('application', { name: 'Canvas' })
    await canvas.getByRole('button', { name: 'Select Cart 1', exact: true }).dblclick()
    const page = canvas.frameLocator('iframe[sandbox="allow-same-origin"]')
    const title = page.getByText('Your cart 1')
    await expect(title).toBeVisible()
    const box = await title.boundingBox()
    if (!box) throw new Error('No title')
    await window.mouse.dblclick(box.x + 20, box.y + box.height / 2)
    const panel = main.getByRole('complementary', { name: 'Screen Cart 1', exact: true })
    await panel.getByRole('combobox', { name: 'Font', exact: true }).click()
    await window.getByRole('option', { name: 'KaTeX_Fraktur' }).click()
    await expect(title).toHaveCSS('font-family', /KaTeX_Fraktur/)
    const loaded = () =>
      title.evaluate(element => [...element.ownerDocument.fonts].filter(({ status }) => status === 'loaded').length)
    await expect.poll(loaded).toBe(1)

    await canvas.press('i')
    await pick(async () => {
      await window.mouse.click(box.x + 40, box.y + 200)
    }, resolve('build/icon.png'))
    const image = page.locator('img[src^="../files/"]')
    await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await shot('font-and-image')
    await window.keyboard.press('Escape')
    await expect(main.getByText('Saved', { exact: true })).toBeVisible()

    // The page as the server sends it, which has an origin of its own.
    const served = await window.evaluate(async () => {
      const source = document.querySelector<HTMLImageElement>('img[src*="/thumbnail"]')?.src ?? ''
      return source.replace(/\/\d+\/thumbnail.*$/, '')
    })
    const files = async () => {
      let html = ''
      for (let version = 1; ; version += 1) {
        const answer = await window.request.get(`${served}/${version}`)
        if (!answer.ok()) return [...new Set(html.match(/files\/[0-9a-f]{64}\.\w+/g))]
        html = await answer.text()
      }
    }
    await expect.poll(async () => (await files()).length).toBe(3)
    for (const name of await files()) expect((await window.request.get(`${served}/../${name}`)).status()).toBe(200)
  })
})
