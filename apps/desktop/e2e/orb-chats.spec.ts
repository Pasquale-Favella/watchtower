import { expect, type Page, test } from '@playwright/test'

import { dismissOnboarding, launchApp, type LaunchedApp } from './app'
import { addProjectAndSelectAgent, createSideChatFixture, removeSideChatFixture } from './side-chat-fixture'

const startChat = async (window: Page, prompt: string) => {
  const newChat = window.getByRole('region', { name: 'New chat', exact: true })
  await newChat.getByRole('textbox', { name: 'Prompt', exact: true }).fill(prompt)
  await newChat.getByRole('textbox', { name: 'Prompt', exact: true }).press('Enter')
  await expect(window.getByRole('region', { name: 'Main conversation', exact: true })).toBeVisible()
}

test('the orb says which chats need the user and its panel answers them', async () => {
  const fixture = createSideChatFixture('e2e/fixtures/director-agent.mjs')
  let launched: LaunchedApp | undefined
  try {
    launched = await launchApp(fixture.directory, undefined, fixture.harness)
    const { app, window } = launched
    await window.setViewportSize({ width: 1280, height: 800 })
    await dismissOnboarding(window)
    await addProjectAndSelectAgent(window, fixture.repository)
    const sidebar = window.getByRole('region', { name: 'Chats', exact: true })
    await startChat(window, 'Migrate the database')
    await sidebar.getByRole('button', { name: 'New chat', exact: true }).click()
    await startChat(window, 'Migrate the database again')
    await sidebar.getByRole('button', { name: 'New chat', exact: true }).click()
    await startChat(window, 'Watch the queue')
    await expect(sidebar.getByRole('button', { name: /^Migrate the database again, / })).toContainText('Approval')

    const surface = async (page: string): Promise<Page> => {
      await expect.poll(() => app.windows().some(candidate => candidate.url().endsWith(page))).toBe(true)
      return app.windows().find(candidate => candidate.url().endsWith(page)) as Page
    }
    const visible = (page: string) =>
      app.evaluate(
        ({ BrowserWindow }, url) =>
          BrowserWindow.getAllWindows()
            .find(win => win.webContents.getURL().endsWith(url))
            ?.isVisible() ?? false,
        page,
      )
    // The panel folds when the native cursor is outside it, and Playwright does not move that one.
    await app.evaluate(({ BrowserWindow, screen }) => {
      screen.getCursorScreenPoint = () => {
        const orb = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('orb.html'))
        const bounds = orb?.getBounds() ?? { x: 0, y: 0, width: 0, height: 0 }
        return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
      }
      BrowserWindow.getAllWindows()[0]?.close()
    })
    const [orb, panel] = await Promise.all([surface('orb.html'), surface('orb-panel.html')])
    const beacon = orb.getByRole('button', { name: /Watchtower panel/ })
    await expect(beacon).toHaveAccessibleName(/, 2 chats need you$/)
    await orb.screenshot({ path: test.info().outputPath('orb-approval.png') })

    // The first close peeks the panel, which folds on its own.
    await expect.poll(() => visible('orb-panel.html')).toBe(true)
    await panel.keyboard.press('Escape')
    await expect.poll(() => visible('orb-panel.html')).toBe(false)
    await beacon.click()
    await expect.poll(() => visible('orb-panel.html')).toBe(true)
    await expect(panel.getByRole('tab', { name: 'Now 2', exact: true })).toHaveAttribute('aria-selected', 'true')
    const request = panel.getByRole('article', { name: 'Migrate the database', exact: true })
    await expect(request.getByText('pnpm db:migrate --env staging', { exact: true })).toBeVisible()
    await expect(panel.getByRole('button', { name: /^Watch the queue/ })).toBeVisible()
    await panel.screenshot({ path: test.info().outputPath('panel-approval.png') })
    // The second click of a double click falls where the next request appears, and must not answer it.
    const allow = await request.getByRole('button', { name: 'Allow once', exact: true }).boundingBox()
    if (!allow) throw new Error('No button to allow the command')
    await panel.mouse.click(allow.x + 5, allow.y + 5)
    const next = panel.getByRole('article', { name: 'Migrate the database again', exact: true })
    await next.waitFor()
    await panel.mouse.click(allow.x + 5, allow.y + 5)
    await expect(panel.getByRole('tab', { name: 'Now 1', exact: true })).toBeVisible()
    await expect(next.getByRole('button', { name: 'Allow once', exact: true })).toBeEnabled()
    await panel.keyboard.press('Escape')
    await expect.poll(() => visible('orb-panel.html')).toBe(false)
    await beacon.click()
    await expect.poll(() => visible('orb-panel.html')).toBe(true)
    await next.getByRole('button', { name: 'Allow once', exact: true }).click()
    await expect(panel.getByText('Nothing needs you', { exact: true }).last()).toBeVisible()
    await expect(panel.getByText('2 ready for you', { exact: true })).toBeVisible()
    await expect(beacon).toHaveAccessibleName(/, 1 chat working$/)
    await panel.screenshot({ path: test.info().outputPath('panel-nothing.png') })
    await orb.screenshot({ path: test.info().outputPath('orb-working.png') })

    await panel.getByRole('tab', { name: 'Spend', exact: true }).click()
    await expect(panel.getByText('Spend over time', { exact: true })).toBeVisible()
    await panel.screenshot({ path: test.info().outputPath('panel-spend.png') })
    await panel.getByRole('tab', { name: 'Now', exact: true }).click()
    await panel.getByRole('button', { name: /^Watch the queue/ }).click()
    await expect.poll(() => visible('index.html')).toBe(true)
    await sidebar.getByRole('button', { name: /^Migrate the database, / }).click()
    await expect(window.getByText('Migrated.', { exact: true })).toBeVisible()
    expect(launched.pageErrors).toEqual([])
  } finally {
    await launched?.close()
    removeSideChatFixture(fixture.directory)
  }
})
