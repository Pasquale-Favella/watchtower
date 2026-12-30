import { expect, test } from '@playwright/test'

import { dismissOnboarding, launchApp, type LaunchedApp } from './app'
import { addProjectAndSelectAgent, createSideChatFixture, removeSideChatFixture } from './side-chat-fixture'

test('a chat with an agent at work stays responsive with Reduce motion on', async () => {
  const fixture = createSideChatFixture()
  let launched: LaunchedApp | undefined
  try {
    launched = await launchApp(fixture.directory, undefined, fixture.harness)
    const { window, pageErrors } = launched
    await dismissOnboarding(window)
    await window.evaluate(() => {
      const key = 'watchtower:settings'
      const settings = JSON.parse(localStorage.getItem(key) ?? '{}') as { state?: object }
      localStorage.setItem(key, JSON.stringify({ ...settings, state: { ...settings.state, reduceMotion: true } }))
    })
    await window.reload()
    await expect(window.locator('html')).toHaveAttribute('data-reduce-motion')
    await addProjectAndSelectAgent(window, fixture.repository)
    const newPrompt = window
      .getByRole('region', { name: 'New chat', exact: true })
      .getByRole('textbox', { name: 'Prompt', exact: true })
    await newPrompt.fill('Keep working until stopped')
    await newPrompt.press('Enter')

    const main = window.getByRole('region', { name: 'Main conversation', exact: true })
    const messages = main.getByRole('region', { name: 'Messages', exact: true })
    await expect(messages.getByText('I will inspect this checkout.', { exact: true })).toBeVisible()
    await expect(messages.getByRole('status').filter({ hasText: 'Working…' })).toBeVisible()
    const elapsed = messages.getByLabel('Elapsed time', { exact: true })
    const before = await elapsed.textContent()
    await expect(elapsed).not.toHaveText(before ?? '')
    const prompt = main.getByRole('textbox', { name: 'Prompt', exact: true })
    await prompt.fill('Still typing')
    await expect(prompt).toHaveText('Still typing')
    expect(pageErrors).toEqual([])
  } finally {
    await launched?.close()
    removeSideChatFixture(fixture.directory)
  }
})
