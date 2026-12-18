import { readFileSync } from 'node:fs'

import { expect, type Locator, type Page, test } from '@playwright/test'

import { launchApp, type LaunchedApp } from './app'
import { createSideChatFixture, removeSideChatFixture, startMainConversation } from './side-chat-fixture'

/** The prompts the fixture agent received, oldest first, as the text it was sent. */
function sentPrompts(protocolLog: string): string[] {
  return readFileSync(protocolLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as { kind: string; prompt?: Array<{ type: string; text?: string }> })
    .filter(entry => entry.kind === 'prompt')
    .map(entry => (entry.prompt ?? []).map(block => block.text ?? '').join('\n'))
}

/** Sends a message from the main composer and skips the fixture's inspection approval, so the chat goes idle. */
async function sendAndSettle(window: Page, text: string): Promise<void> {
  const main = window.getByRole('region', { name: 'Main conversation', exact: true })
  const prompt = main.getByRole('textbox', { name: 'Prompt', exact: true })
  await prompt.pressSequentially(text)
  await prompt.press('Enter')
  const requests = main.getByRole('region', { name: 'Approvals and questions', exact: true })
  await requests.getByRole('button', { name: 'Skip inspection', exact: true }).click()
  await expect(requests.getByRole('button', { name: 'Skip inspection', exact: true })).toHaveCount(0)
}

/** Reveals a response's action row the way a reader does, by hovering it. */
async function turnAction(turn: Locator, name: string): Promise<Locator> {
  await turn.hover()
  const action = turn.getByRole('button', { name, exact: true })
  await expect(action).toBeVisible()
  return action
}

test('replies to a response from the composer and forks a response into a linked chat', async () => {
  const fixture = createSideChatFixture()
  let launched: LaunchedApp | undefined
  try {
    launched = await launchApp(fixture.directory, undefined, fixture.harness)
    const { window } = launched
    await startMainConversation(window, fixture.repository, 'Fork source marker')
    const main = window.getByRole('region', { name: 'Main conversation', exact: true })
    const messages = main.getByRole('region', { name: 'Messages', exact: true })
    const turns = messages.getByRole('article', { name: 'Assistant turn', exact: true })
    await expect(turns).toHaveCount(1)
    // The timeline is virtualized, so its DOM order is not the reading order: pin the first response by its durable
    // identity rather than by position, so later turns never stand in for it.
    const firstTurnIdentity = (await turns.getByText(/^Durable event sequences /).textContent()) ?? ''
    expect(firstTurnIdentity).not.toBe('')
    const firstTurn = turns.filter({ has: window.getByText(firstTurnIdentity, { exact: true }) })
    await expect(firstTurn.getByRole('button', { name: 'Copy response', exact: true })).toBeAttached()

    // The response text and its action row are separate timeline rows, yet hovering the text reveals the actions.
    const actionRow = firstTurn.locator('[data-slot="message-actions"]')
    await expect(actionRow).toHaveCSS('opacity', '0')
    await messages.getByText('I will inspect this checkout.').first().hover()
    await expect(actionRow).toHaveCSS('opacity', '1')
    await expect(actionRow.getByRole('button', { name: 'Fork from this response', exact: true })).toBeVisible()
    await expect(actionRow.getByRole('button', { name: 'Reply to this response', exact: true })).toBeVisible()
    await window.mouse.move(0, 0)
    await expect(actionRow).toHaveCSS('opacity', '0')

    // Reply: the response is quoted into the composer as a chip, sent with the message, and named to the agent.
    await (await turnAction(firstTurn, 'Reply to this response')).click()
    const composer = main.getByRole('region', { name: 'Conversation composer', exact: true })
    const replyChip = composer.getByLabel(/^Reply to I will inspect this checkout\./)
    await expect(replyChip).toBeVisible()
    await expect(main.getByRole('textbox', { name: 'Prompt', exact: true })).toBeFocused()
    await sendAndSettle(window, 'Answer to the reply marker')
    const replyMessage = messages
      .getByRole('article', { name: 'User message', exact: true })
      .filter({ hasText: 'Answer to the reply marker' })
    await expect(replyMessage.getByLabel(/^Reply to I will inspect this checkout\./)).toBeVisible()
    await expect(composer.getByLabel(/^Reply to /)).toHaveCount(0)
    await expect.poll(() => sentPrompts(fixture.protocolLog).at(-1) ?? '').toContain('<watchtower_reply_to>')
    expect(sentPrompts(fixture.protocolLog).at(-1)).toContain('begins: "I will inspect this checkout.')

    // Fork: the first response opens a new chat of the same Project that holds the conversation up to it.
    await (await turnAction(firstTurn, 'Fork from this response')).click()
    const header = window.locator('header[aria-label="Chat header"]')
    await expect(header).toContainText('Fork source marker (fork)')
    const forkedFrom = main.locator('[data-slot="forked-from"]')
    await expect(forkedFrom).toContainText('Forked from')
    await expect(forkedFrom.getByRole('button', { name: /^Open chat Fork source marker/ })).toBeVisible()
    await expect(
      window
        .getByRole('region', { name: 'Chats', exact: true })
        .getByRole('button', { name: /^Fork source marker \(fork\), / }),
    ).toBeVisible()
    const promptsBeforeFork = sentPrompts(fixture.protocolLog).length
    await sendAndSettle(window, 'Continue in the fork marker')
    await expect.poll(() => sentPrompts(fixture.protocolLog).length).toBeGreaterThan(promptsBeforeFork)
    const forkPrompt = sentPrompts(fixture.protocolLog).at(-1) ?? ''
    // The request comes first and the source history after it, as prior conversation.
    expect(forkPrompt.indexOf('Continue in the fork marker')).toBeGreaterThanOrEqual(0)
    expect(forkPrompt.indexOf('Continue in the fork marker')).toBeLessThan(
      forkPrompt.indexOf('This chat was forked from the chat'),
    )
    expect(forkPrompt).toContain('This chat was forked from the chat')
    expect(forkPrompt).toContain('User: Fork source marker')
    expect(forkPrompt).toContain('Assistant: I will inspect this checkout.')
    // The turn after the fork point stays in the source chat.
    expect(forkPrompt).not.toContain('Answer to the reply marker')

    // The source shows the fork under the response it was made from, and opens it from there.
    await forkedFrom.getByRole('button', { name: /^Open chat Fork source marker/ }).click()
    await expect(header).not.toContainText('(fork)')
    const forkedTo = firstTurn.locator('[data-slot="forked-to"]')
    await expect(forkedTo).toContainText('Forked to')
    await forkedTo.getByRole('button', { name: 'Open chat Fork source marker (fork)', exact: true }).click()
    await expect(header).toContainText('Fork source marker (fork)')
    expect(launched.pageErrors).toEqual([])
  } finally {
    await launched?.close()
    removeSideChatFixture(fixture.directory)
  }
})
