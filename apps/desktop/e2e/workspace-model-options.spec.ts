import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { expect, test } from '@playwright/test'

import { dismissOnboarding, launchApp } from './app'
import { openSideChatFromPanel } from './side-chat-fixture'

test('scratch chat keeps native model, effort, mode, and permission choices exact', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'watchtower-model-options-'))
  const harnessDirectory = join(directory, 'bin')
  const protocolLog = join(directory, 'protocol.jsonl')
  let launched: Awaited<ReturnType<typeof launchApp>> | undefined

  try {
    mkdirSync(harnessDirectory)
    const script = resolve('e2e/fixtures/workspace-agent.mjs')
    const shim = join(harnessDirectory, process.platform === 'win32' ? 'gemini.cmd' : 'gemini')
    writeFileSync(
      shim,
      process.platform === 'win32'
        ? `@echo off\r\n"${process.execPath}" "${script}" "${protocolLog}" %*\r\n`
        : `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' '${script.replaceAll("'", "'\\''")}' '${protocolLog.replaceAll("'", "'\\''")}' "$@"\n`,
    )
    if (process.platform !== 'win32') chmodSync(shim, 0o755)

    launched = await launchApp(directory, undefined, harnessDirectory)
    const { window } = launched
    await dismissOnboarding(window)

    const newChat = window.getByRole('region', { name: 'New chat', exact: true })
    const project = newChat.getByRole('combobox', { name: 'Project', exact: true })
    const prompt = newChat.getByRole('textbox', { name: 'Prompt', exact: true })
    await expect(newChat).toBeVisible()
    await expect(project).toHaveText('No project')
    await expect(prompt).toBeEditable()
    await expect(newChat.getByRole('list', { name: 'Attachments', exact: true })).toHaveCount(0)
    await expect(window.locator('[data-terminal-owner="drawer"]')).toHaveCount(0)

    await newChat.getByRole('button', { name: 'Agent and model', exact: true }).click()
    const picker = window.getByRole('dialog', { name: 'Choose agent and model', exact: true })
    await expect(picker).toBeVisible()
    await expect(picker.getByText("Let's set up your agent", { exact: true })).toBeVisible()
    await expect(picker.getByText('Loading models\u2026', { exact: true })).toHaveCount(0)
    await window.screenshot({ path: test.info().outputPath('workspace-agent-setup.png'), fullPage: true })
    await picker
      .getByRole('group', { name: 'Agents', exact: true })
      .getByRole('button', { name: 'Gemini CLI', exact: true })
      .click()
    await expect(picker.getByText('Agent options', { exact: true })).toBeVisible()
    await expect(picker.getByRole('radiogroup', { name: 'Effort', exact: true })).toBeVisible()
    const previewWidths = await picker.locator('[data-effort-column]').evaluate(column => ({
      picker: column.closest('[role="dialog"]')?.getBoundingClientRect().width,
      options: column.getBoundingClientRect().width,
    }))
    const agentOption = picker.getByRole('button', { name: 'Agent: General', exact: true })
    await agentOption.press('ArrowRight')
    const agentMenu = window.getByRole('menu')
    await expect(agentMenu.getByRole('menuitemradio', { name: 'Reviewer', exact: true })).toBeVisible()
    await window.keyboard.press('ArrowLeft')
    await expect(agentMenu).toHaveCount(0)
    await expect(agentOption).toBeFocused()
    await agentOption.press('ArrowRight')
    await window.getByRole('menuitemradio', { name: 'Reviewer', exact: true }).click()
    await expect(picker.getByRole('button', { name: 'Agent: Reviewer', exact: true })).toBeVisible()
    await picker.getByRole('button', { name: 'Agent: Reviewer', exact: true }).press('ArrowRight')
    await window.getByRole('menuitemradio', { name: 'Default', exact: true }).click()
    await expect(picker.getByRole('button', { name: 'Agent: Default', exact: true })).toBeVisible()
    await picker.getByRole('button', { name: 'Agent: Default', exact: true }).press('ArrowRight')
    await window.getByRole('menuitemradio', { name: 'Reviewer', exact: true }).click()
    await expect(picker.getByRole('button', { name: 'Agent: Reviewer', exact: true })).toBeVisible()
    await expect(newChat.getByRole('button', { name: 'Agent and model', exact: true })).toHaveText('Choose an agent')
    await picker.getByRole('option', { name: 'Fixture model', exact: true }).click()
    await expect(picker.getByRole('button', { name: 'Agent: Reviewer', exact: true })).toBeVisible()
    const committedWidths = await picker.locator('[data-effort-column]').evaluate(column => ({
      picker: column.closest('[role="dialog"]')?.getBoundingClientRect().width,
      options: column.getBoundingClientRect().width,
    }))
    expect(committedWidths).toEqual(previewWidths)

    await picker
      .getByRole('radiogroup', { name: 'Effort', exact: true })
      .getByRole('radio', { name: 'High', exact: true })
      .click()

    await picker.getByRole('button', { name: 'Mode: Code', exact: true }).click()
    await window.getByRole('menuitemradio', { name: 'Plan', exact: true }).click()
    await window.screenshot({ path: test.info().outputPath('workspace-model-options.png'), fullPage: true })
    await window.keyboard.press('Escape')
    await expect(picker).toHaveCount(0)
    const trigger = newChat.getByRole('button', { name: 'Agent and model', exact: true })
    await expect(trigger).toHaveText('Fixture modelHigh')
    await trigger.hover()
    await expect(
      window.getByRole('tooltip', { name: 'Gemini CLI \u00b7 Fixture model \u00b7 High', exact: true }),
    ).toBeVisible()

    await trigger.click()
    await expect(picker).toBeVisible()
    const favoritesRail = picker.getByRole('button', { name: 'Favorites', exact: true })
    await expect(favoritesRail).toHaveAttribute('aria-pressed', 'false')
    await favoritesRail.click()
    await expect(favoritesRail).toHaveAttribute('aria-pressed', 'true')
    await expect(picker.getByText('Star models to see them here.', { exact: true })).toBeVisible()
    await picker
      .getByRole('group', { name: 'Agents', exact: true })
      .getByRole('button', { name: 'Gemini CLI', exact: true })
      .click()
    await expect(favoritesRail).toHaveAttribute('aria-pressed', 'false')
    const star = picker.getByRole('button', { name: 'Favorite Fixture model', exact: true })
    await expect(star).toHaveAttribute('aria-pressed', 'false')
    await star.click()
    await expect(star).toHaveAttribute('aria-pressed', 'true')
    await favoritesRail.click()
    const favoriteOption = picker
      .getByRole('listbox', { name: 'Favorite models', exact: true })
      .getByRole('option', { name: 'Fixture model', exact: true })
    await expect(favoriteOption).toBeVisible()
    await expect(favoriteOption).toHaveAccessibleDescription('Gemini CLI')
    await window.keyboard.press('Escape')
    await expect(picker).toHaveCount(0)

    await trigger.click()
    await expect(picker).toBeVisible()
    await expect(picker.getByRole('button', { name: 'Favorites', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(favoriteOption).toHaveAttribute('aria-selected', 'true')
    await window.screenshot({ path: test.info().outputPath('workspace-model-favorites.png'), fullPage: true })
    await window.keyboard.press('Escape')
    await expect(picker).toHaveCount(0)

    await prompt.fill('Check this scratch workspace')
    await prompt.press('Enter')

    const requests = window.getByRole('region', { name: 'Approvals and questions', exact: true })
    await expect(requests.getByText('Inspect checkout status', { exact: true }).first()).toBeVisible()
    await expect(requests.getByText('git status --short', { exact: true })).toBeVisible()
    await expect(requests.getByText('fixture-checkout', { exact: true })).toBeVisible()
    await expect(requests.getByRole('button', { name: 'More options', exact: true })).toBeEnabled()
    await requests.getByRole('button', { name: 'More options', exact: true }).click()
    await window.getByRole('menuitem', { name: 'Always inspect', exact: true }).click()
    await expect(window.getByText('Checkout inspection finished.', { exact: true })).toBeVisible()

    const records = readFileSync(protocolLog, 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as { kind: string; params?: Record<string, unknown>; result?: unknown })
    const configUpdates = records
      .filter(record => record.kind === 'session/set_config_option')
      .map(record => ({ configId: record.params?.configId, value: record.params?.value }))
      .sort((left, right) => String(left.configId).localeCompare(String(right.configId)))
    expect(configUpdates).toEqual([
      { configId: 'agent', value: 'reviewer' },
      { configId: 'effort', value: 'high' },
    ])
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'session/set_mode',
          params: expect.objectContaining({ modeId: 'plan' }),
        }),
        expect.objectContaining({
          kind: 'session/set_model',
          params: expect.objectContaining({ modelId: 'fixture-model' }),
        }),
        expect.objectContaining({
          kind: 'decision',
          result: { outcome: { outcome: 'selected', optionId: 'fixture-read-always' } },
        }),
      ]),
    )
    // Without a saved pick, as in a chat another agent started, the composer shows what the chat last ran with.
    const main = window.getByRole('region', { name: 'Main conversation', exact: true })
    const mainTrigger = main
      .getByRole('region', { name: 'Conversation composer', exact: true })
      .getByRole('button', { name: 'Agent and model', exact: true })
    await expect(mainTrigger).toHaveText('Fixture modelHigh')
    await window.evaluate(() => {
      localStorage.removeItem('watchtower.workspace.composer-preferences.v1')
      localStorage.removeItem('watchtower.workspace.agent-preferences.v1')
    })
    await window.reload()
    await expect(mainTrigger).toHaveText('Fixture modelHigh')

    // A side chat and a fork start with the model and effort their source shows.
    const { side } = await openSideChatFromPanel(window)
    await expect(side.getByRole('button', { name: 'Agent and model', exact: true })).toHaveText('Fixture modelHigh')
    const turn = main.getByRole('article', { name: 'Assistant turn', exact: true }).first()
    await turn.hover()
    await turn.getByRole('button', { name: 'Fork from this response', exact: true }).click()
    await expect(window.locator('header[aria-label="Chat header"]')).toContainText('(fork)')
    await expect(mainTrigger).toHaveText('Fixture modelHigh')

    expect(launched.pageErrors).toEqual([])
    await launched.close()
    launched = undefined
  } finally {
    if (launched?.pageErrors.length) {
      await test.info().attach('renderer-errors', {
        body: launched.pageErrors.map(error => error.stack ?? error.message).join('\n'),
        contentType: 'text/plain',
      })
    }
    await launched?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
