import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { expect, type Locator, type Page, test } from '@playwright/test'

import { dismissOnboarding, launchApp, type LaunchedApp } from './app'
import { addProjectAndSelectAgent, createSideChatFixture, removeSideChatFixture } from './side-chat-fixture'

async function setUpDirector(window: Page, director: Locator, projects: ReadonlyArray<string>) {
  await director.getByRole('button', { name: 'Set up Director', exact: true }).click()
  const settings = window.getByRole('dialog', { name: 'Settings', exact: true })
  await settings.getByRole('button', { name: 'Agent and model', exact: true }).click()
  await window.getByRole('button', { name: 'Gemini CLI', exact: true }).click()
  const model = window.getByRole('option', { name: /^Fixture model/ })
  await model.click()
  await expect(model).toHaveCount(0)
  await settings.getByRole('button', { name: 'Choose projects', exact: true }).click()
  for (const name of projects) await window.getByRole('menuitemcheckbox', { name, exact: true }).click()
  await window.keyboard.press('Escape')
  await window.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)
}

test('Director drafts a reply for a stopped chat, and sends one the user orders', async () => {
  const fixture = createSideChatFixture('e2e/fixtures/director-agent.mjs')
  let launched: LaunchedApp | undefined
  try {
    launched = await launchApp(fixture.directory, undefined, fixture.harness)
    const { window } = launched
    await window.setViewportSize({ width: 1280, height: 800 })
    await dismissOnboarding(window)
    await addProjectAndSelectAgent(window, fixture.repository)
    const newChat = window.getByRole('region', { name: 'New chat', exact: true })
    await newChat.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Fix the parser')
    await newChat.getByRole('textbox', { name: 'Prompt', exact: true }).press('Enter')
    const chat = window.getByRole('region', { name: 'Main conversation', exact: true })
    await expect(chat.getByText('Shall I update the docs too?')).toBeVisible()

    const sidebar = window.getByRole('region', { name: 'Chats', exact: true })
    await sidebar.getByRole('button', { name: 'Director', exact: true }).click()
    const director = window.getByRole('main', { name: 'Director', exact: true })
    await director.getByRole('button', { name: 'Set up Director', exact: true }).click()
    const settings = window.getByRole('dialog', { name: 'Settings', exact: true })
    await settings.getByRole('button', { name: 'Agent and model', exact: true }).click()
    await window.getByRole('button', { name: 'Gemini CLI', exact: true }).click()
    const model = window.getByRole('option', { name: /^Fixture model/ })
    await model.click()
    await expect(model).toHaveCount(0)
    await settings.getByRole('button', { name: 'Choose projects', exact: true }).click()
    await window.getByRole('menuitemcheckbox', { name: 'repository', exact: true }).click()
    await window.keyboard.press('Escape')
    await expect(settings.getByRole('button', { name: '1 project', exact: true })).toBeVisible()
    await settings.getByRole('tab', { name: 'Learning', exact: true }).click()
    await expect(settings.getByText(/^Next check at /)).toBeVisible()
    await expect(settings.getByRole('tab', { name: 'Learning', exact: true })).toHaveAttribute('aria-selected', 'true')
    await window.screenshot({ path: test.info().outputPath('director-settings.png'), animations: 'disabled' })
    await window.keyboard.press('Escape')
    await expect(settings).toHaveCount(0)
    await expect(director.getByText(/^Next check at /)).toBeVisible()

    await director.getByRole('button', { name: 'Check now', exact: true }).click()
    await expect(director.getByRole('tab', { name: 'Review 1', exact: true })).toBeVisible()
    const proposal = director.getByRole('article', { name: 'Proposal for Fix the parser', exact: true })
    await expect(proposal.getByText('Yes, update the docs too.', { exact: true })).toBeVisible()
    await expect(director.getByText('One chat waits for you in Review.')).toBeVisible()
    await window.screenshot({ path: test.info().outputPath('director-chat.png'), animations: 'disabled' })
    await director.getByRole('tab', { name: 'Review 1', exact: true }).click()
    await window.screenshot({ path: test.info().outputPath('director-review.png'), animations: 'disabled' })
    await proposal.getByRole('button', { name: 'Approve and send', exact: true }).click()
    await expect(director.getByText('Nothing to review', { exact: true })).toBeVisible()

    await director.getByRole('tab', { name: 'Chat', exact: true }).click()
    await expect(proposal.getByText('Approved', { exact: true })).toBeVisible()
    const prompt = director.getByRole('textbox', { name: 'Prompt', exact: true })
    await prompt.fill('Always ask for tests')
    await prompt.press('Enter')
    await expect(director.getByRole('tab', { name: 'Lessons 1', exact: true })).toBeVisible()
    await expect(director.getByText('I will ask for tests from now on.', { exact: true })).toBeVisible()
    await prompt.fill('Tell that chat to add a test')
    await prompt.press('Enter')
    await expect(director.getByText('Please add a test.', { exact: true })).toBeVisible()
    await window.screenshot({ path: test.info().outputPath('director-order.png'), animations: 'disabled' })
    await director.getByRole('tab', { name: 'Lessons 1', exact: true }).click()
    await expect(director.getByText('Always ask for tests.', { exact: true })).toBeVisible()
    await window.screenshot({ path: test.info().outputPath('director-lessons.png'), animations: 'disabled' })

    await sidebar.getByRole('button', { name: /^Fix the parser, / }).click()
    await expect(chat.getByText('Yes, update the docs too.', { exact: true })).toBeVisible()
    await expect(chat.getByText('Please add a test.', { exact: true })).toBeVisible()
    await expect(chat.getByText('Done.', { exact: true })).toHaveCount(2)
    await window.screenshot({ path: test.info().outputPath('director-messages.png'), animations: 'disabled' })

    const chatPrompt = chat.getByRole('textbox', { name: 'Prompt', exact: true })
    await chatPrompt.fill('Fix the parser again')
    await chatPrompt.press('Enter')
    await expect(chat.getByText('Shall I update the docs too?')).toHaveCount(2)
    await sidebar.getByRole('button', { name: /^Director/ }).click()
    await director.getByRole('tab', { name: 'Autonomous', exact: true }).click()
    await director.getByRole('button', { name: 'Check now', exact: true }).click()
    await director.getByRole('tab', { name: 'Activity', exact: true }).click()
    const sent = director.getByRole('button', { name: /Sent.*Fix the parser/ })
    await sent.click()
    await expect(director.getByText(/^The chat finished/)).toBeVisible()
    await window.screenshot({ path: test.info().outputPath('director-activity.png'), animations: 'disabled' })
    await sidebar.getByRole('button', { name: /^Fix the parser, / }).click()
    await expect(chat.getByText('sent for you')).toBeVisible()
    expect(launched.pageErrors).toEqual([])
  } finally {
    await launched?.close()
    removeSideChatFixture(fixture.directory)
  }
})

test('Review and Activity can show one project', async () => {
  const fixture = createSideChatFixture('e2e/fixtures/director-agent.mjs')
  const website = join(fixture.directory, 'website')
  mkdirSync(website)
  let launched: LaunchedApp | undefined
  try {
    launched = await launchApp(fixture.directory, undefined, fixture.harness)
    const { window } = launched
    await window.setViewportSize({ width: 1280, height: 800 })
    await dismissOnboarding(window)
    const sidebar = window.getByRole('region', { name: 'Chats', exact: true })
    const chat = window.getByRole('region', { name: 'Main conversation', exact: true })
    for (const [folder, task] of [
      [fixture.repository, 'Fix the parser'],
      [website, 'Fix the parser on the site'],
    ] as const) {
      if (folder === website) await sidebar.getByRole('button', { name: 'New chat', exact: true }).click()
      await addProjectAndSelectAgent(window, folder)
      const prompt = window
        .getByRole('region', { name: 'New chat', exact: true })
        .getByRole('textbox', { name: 'Prompt', exact: true })
      await prompt.fill(task)
      await prompt.press('Enter')
      await expect(chat.getByText('Shall I update the docs too?')).toBeVisible()
    }

    await sidebar.getByRole('button', { name: 'Director', exact: true }).click()
    const director = window.getByRole('main', { name: 'Director', exact: true })
    await setUpDirector(window, director, ['repository', 'website'])

    for (const waiting of [1, 2]) {
      await director.getByRole('button', { name: 'Check now', exact: true }).click()
      await expect(director.getByRole('tab', { name: `Review ${waiting}`, exact: true })).toBeVisible()
    }
    await director.getByRole('tab', { name: 'Review 2', exact: true }).click()
    const proposals = director.getByRole('article', { name: /^Proposal for / })
    await expect(proposals).toHaveCount(2)
    const project = director.getByRole('combobox', { name: 'Project', exact: true })
    await project.click()
    await expect(window.getByRole('option', { name: 'All projects 2' })).toBeVisible()
    await window.screenshot({ path: test.info().outputPath('director-review-projects.png'), animations: 'disabled' })
    await window.getByRole('option', { name: /website 1$/ }).click()
    await expect(proposals).toHaveCount(1)
    await expect(director.getByText('1 of 2 waiting', { exact: true })).toBeVisible()
    await window.screenshot({ path: test.info().outputPath('director-review-project.png'), animations: 'disabled' })
    await proposals.getByRole('button', { name: 'Correct', exact: true }).click()
    await proposals.getByRole('textbox', { name: 'Your reply', exact: true }).fill('Yes, in English.')
    await project.click()
    const repository = window.getByRole('option', { name: /repository 1$/ })
    await expect(repository).toBeVisible()
    await window.keyboard.type('rep')
    await expect(repository).toBeFocused()
    await window.keyboard.press('Enter')
    await expect(project).toContainText('repository')
    await project.click()
    await window.getByRole('option', { name: /website 1$/ }).click()
    await expect(proposals.getByRole('textbox', { name: 'Your reply', exact: true })).toHaveValue('Yes, in English.')
    await proposals.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(director.getByText('Nothing to review in website', { exact: true })).toBeVisible()
    await window.screenshot({ path: test.info().outputPath('director-review-empty.png'), animations: 'disabled' })

    await director.getByRole('tab', { name: 'Activity', exact: true }).click()
    await expect(project).toContainText('website')
    await expect(director.getByRole('listitem')).toHaveCount(1)
    await project.click()
    await window.screenshot({ path: test.info().outputPath('director-activity-project.png'), animations: 'disabled' })
    await window.getByRole('option', { name: 'All projects', exact: true }).click()
    await expect(director.getByRole('listitem')).toHaveCount(2)
    expect(launched.pageErrors).toEqual([])
  } finally {
    await launched?.close()
    removeSideChatFixture(fixture.directory)
  }
})

test('Director finds habits in the chats, and the user decides which become lessons', async () => {
  const fixture = createSideChatFixture('e2e/fixtures/director-agent.mjs')
  let launched: LaunchedApp | undefined
  try {
    launched = await launchApp(fixture.directory, undefined, fixture.harness)
    const { window } = launched
    const shot = (name: string) =>
      window.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled' })
    await window.setViewportSize({ width: 1280, height: 800 })
    await dismissOnboarding(window)
    const sidebar = window.getByRole('region', { name: 'Chats', exact: true })
    const chat = window.getByRole('region', { name: 'Main conversation', exact: true })
    for (const [index, task] of [
      'Split this, one thing per PR, and run the type check. Make the answer shorter.',
      'Only one thing in this PR please. You forgot the type check, and shorter answers.',
    ].entries()) {
      if (index === 0) await addProjectAndSelectAgent(window, fixture.repository)
      else {
        await sidebar.getByRole('button', { name: 'New chat', exact: true }).click()
        await window.getByRole('combobox', { name: 'Project', exact: true }).click()
        await window.getByRole('option', { name: /^repository/ }).click()
      }
      const prompt = window
        .getByRole('region', { name: 'New chat', exact: true })
        .getByRole('textbox', { name: 'Prompt', exact: true })
      await prompt.fill(task)
      await prompt.press('Enter')
      await expect(chat.getByText('Done.', { exact: true })).toBeVisible()
    }

    await sidebar.getByRole('button', { name: 'Director', exact: true }).click()
    const director = window.getByRole('main', { name: 'Director', exact: true })
    await setUpDirector(window, director, ['repository'])

    await director.getByRole('tab', { name: 'Lessons', exact: true }).click()
    await director.getByRole('button', { name: 'Add lesson', exact: true }).click()
    await director.getByRole('textbox', { name: 'Lesson', exact: true }).fill('Run the tests.')
    await director.getByRole('button', { name: 'Save', exact: true }).click()
    const learn = director.getByRole('button', { name: 'Learn from my chats', exact: true })
    await learn.click()
    const suggestions = director.getByRole('region', { name: '3 suggestions from your chats', exact: true })
    await expect(suggestions).toBeVisible()
    await expect(suggestions.getByText('Left out: 1 not said in two chats.')).toBeVisible()
    await expect(director.getByRole('tab', { name: 'Lessons 3 new', exact: true })).toBeVisible()
    const similar = suggestions.getByRole('listitem', { name: 'Run the tests and the type check.', exact: true })
    const single = suggestions.getByRole('listitem', { name: 'Keep each pull request to one change.', exact: true })
    await expect(similar.getByText('“Run the tests.”')).toBeVisible()
    await expect(single.getByText('one thing per PR', { exact: true })).toBeVisible()
    await shot('learn-suggestions')
    await learn.click()
    await expect(window.getByText('Answer the suggestions you have first')).toBeVisible()

    await single.getByRole('button', { name: /^Edit suggestion/ }).click()
    const text = single.getByRole('textbox', { name: 'Lesson', exact: true })
    await text.fill('One change per pull request.')
    await single.getByRole('tab', { name: 'repository', exact: true }).click()
    await shot('learn-edit')
    await window.setViewportSize({ width: 860, height: 800 })
    await shot('learn-narrow')
    await window.setViewportSize({ width: 1280, height: 800 })
    await window.evaluate(() => document.documentElement.classList.toggle('dark'))
    await shot('learn-other-theme')
    await window.evaluate(() => document.documentElement.classList.toggle('dark'))
    await director.getByRole('tab', { name: 'Review', exact: true }).click()
    await director.getByRole('tab', { name: 'Lessons 3 new', exact: true }).click()
    await expect(text).toHaveValue('One change per pull request.')
    await expect(text).not.toBeFocused()
    await text.press('Escape')
    await expect(single).toBeFocused()
    await single.getByRole('button', { name: /^Edit suggestion/ }).click()
    await text.fill('One change per pull request.')
    await single.getByRole('tab', { name: 'repository', exact: true }).click()
    await text.press('Enter')
    await expect(director.getByRole('switch', { name: 'Use lesson: One change per pull request.' })).toBeVisible()

    const two = director.getByRole('region', { name: '2 suggestions from your chats', exact: true })
    await expect(two.locator('li:focus')).toHaveCount(1)
    await two.getByRole('button', { name: 'Replace it', exact: true }).click()
    await expect(
      director.getByRole('switch', { name: 'Use lesson: Run the tests and the type check.', exact: true }),
    ).toBeVisible()
    await expect(director.getByRole('switch', { name: 'Use lesson: Run the tests.', exact: true })).toHaveCount(0)
    await director.getByRole('button', { name: 'Reject', exact: true }).click()
    await expect(director.getByText(/^Nothing to approve\. Director read 2 chats in 1 project/)).toBeVisible()
    await expect(director.locator('[data-suggestions]')).toBeFocused()
    await shot('learn-answered')
    await learn.click()
    await expect(window.getByText(/^Nothing new to learn from yet/)).toBeVisible()
    await director.getByRole('tab', { name: 'Chat', exact: true }).click()
    await expect(director.getByText('Looking for habits in what you wrote')).toBeVisible()
    await expect(director.getByText('I found 3 habits.')).toBeVisible()
    await shot('learn-chat')
    expect(launched.pageErrors).toEqual([])
  } finally {
    await launched?.close()
    removeSideChatFixture(fixture.directory)
  }
})
