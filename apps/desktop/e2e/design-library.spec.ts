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
    await expect(copies.nth(1)).toHaveCSS('background-color', 'rgb(17, 34, 51)')
    await expect(copies.nth(0)).toHaveCSS('background-color', before.backgroundColor)
    await shot('variant')
    await component.getByRole('combobox', { name: 'tone' }).click()
    await window.getByRole('option', { name: 'default' }).click()
    await expect(copies.nth(1)).toHaveCSS('background-color', before.backgroundColor)

    await window.getByRole('button', { name: 'Components and tokens' }).click()
    await expect(main.getByRole('region', { name: 'Components' }).getByText('2 uses')).toBeVisible()
    await shot('components')
  })
})
