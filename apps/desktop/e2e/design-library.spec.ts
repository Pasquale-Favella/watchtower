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
  })
})
