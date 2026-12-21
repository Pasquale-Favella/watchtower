import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { expect, type Locator, test } from '@playwright/test'

import { dismissOnboarding, launchApp } from './app'
import { pdfFixture } from './fixtures/attachments'
import { invokeRpc, invokeRpcStreamFirst } from './rpc-probe'

function observeSubmissionUi(): void {
  new MutationObserver(() => {
    if (document.body?.textContent?.includes('Unconfirmed message')) {
      sessionStorage.setItem('unconfirmed-message-seen', 'true')
    }
  }).observe(document, { subtree: true, childList: true, characterData: true })
}

async function expectPromptValue(prompt: Locator, value: string): Promise<void> {
  await expect
    .poll(() =>
      prompt.evaluate(element =>
        Array.from(element.children)
          .map(paragraph => paragraph.textContent ?? '')
          .join('\n'),
      ),
    )
    .toBe(value)
}

test('composer drives an isolated protocol peer, restores drafts and approval state, and controls queued work', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'watchtower-controls-'))
  const repository = join(directory, 'repository')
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
    execFileSync('git', ['init', repository], { stdio: 'pipe', windowsHide: true })
    writeFileSync(join(repository, 'README.md'), 'Fixture repository\n')
    for (const folder of ['client', 'server']) {
      mkdirSync(join(repository, folder))
      writeFileSync(join(repository, folder, 'shared.ts'), `export const owner = '${folder}'\n`)
    }
    writeFileSync(join(repository, 'WorkspacePromptInput.tsx'), 'export const composer = true\n')
    mkdirSync(join(repository, '.agents', 'skills', 'review'), { recursive: true })
    writeFileSync(
      join(repository, '.agents', 'skills', 'review', 'SKILL.md'),
      'Check the tests before suggesting a fix.',
    )
    writeFileSync(join(repository, 'notes.txt'), 'Original attached notes')
    execFileSync('git', ['add', '.'], { cwd: repository, stdio: 'pipe', windowsHide: true })
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Workspace Test',
        '-c',
        'user.email=workspace@example.invalid',
        'commit',
        '-m',
        'Initial fixture',
      ],
      { cwd: repository, stdio: 'pipe', windowsHide: true },
    )
    launched = await launchApp(directory, undefined, harnessDirectory)
    const { window } = launched
    await dismissOnboarding(window)
    await window.addInitScript(observeSubmissionUi)
    await window.evaluate(observeSubmissionUi)
    await window.getByRole('combobox', { name: 'Project', exact: true }).click()
    await window.getByRole('option', { name: /^Add project/ }).click()
    const addProject = window.getByRole('dialog', { name: 'Add project' })
    await addProject.getByRole('option', { name: /^Local folder/ }).click()
    const folder = addProject.getByRole('combobox', { name: 'Project folder', exact: true })
    await expect(folder).toHaveValue('~/')
    await folder.fill(`${directory}${process.platform === 'win32' ? '\\' : '/'}rep`)
    await expect(addProject.getByRole('option', { name: 'repository', exact: true })).toBeVisible()
    await folder.press('Tab')
    await expect(folder).toHaveValue(new RegExp(`repository[\\\\/]$`))
    await expect(addProject.getByRole('option', { name: '..', exact: true })).toBeVisible()
    await folder.press('Enter')
    const header = window.locator('header[aria-label="Chat header"]')
    const newChat = window.getByRole('region', { name: 'New chat', exact: true })
    const projectPicker = newChat.getByRole('combobox', { name: 'Project', exact: true })
    await expect(newChat).toBeVisible()
    await expect(projectPicker).toHaveText('repository')
    await expect(header).toHaveCount(1)
    await expect(header.getByRole('heading', { name: 'New chat', exact: true })).toBeVisible()
    await expect(header.getByRole('button', { name: 'Terminal', exact: true })).toBeEnabled()
    await header.getByRole('button', { name: 'Terminal', exact: true }).click()
    const draftTerminal = window.locator('[data-terminal-owner="drawer"]')
    await expect(draftTerminal).toBeVisible()
    // Input reaches the shell once the session runs, which its first output (the prompt) shows.
    await expect(draftTerminal.locator('.xterm-rows')).toContainText(/\S/)
    const terminalInput = draftTerminal.locator('.xterm-helper-textarea').first()
    await terminalInput.pressSequentially('echo WT_TERMINAL_ADOPTION')
    await terminalInput.press('Enter')
    const draftTarget = await window.evaluate(() => {
      const contexts = JSON.parse(
        localStorage.getItem('watchtower.workspace.draft-panel-contexts.v1') ?? '{}',
      ) as Record<string, string>
      const projectId = Object.keys(contexts).find(key => key !== 'scratch')
      if (!projectId) throw new Error('Project draft was not retained')
      return { kind: 'draft' as const, projectId, draftId: contexts[projectId] }
    })
    await expect
      .poll(async () => {
        const result = await invokeRpcStreamFirst(window, 'terminal:attach', {
          target: draftTarget,
          terminalId: 'term-1',
        })
        return result.ok ? ((result.value as { data?: string }).data ?? '') : ''
      })
      .toContain('WT_TERMINAL_ADOPTION')
    await header.getByRole('button', { name: 'Terminal', exact: true }).click()
    const draftDetailsToggle = header.getByRole('button', { name: 'Conversation details', exact: true })
    if ((await draftDetailsToggle.getAttribute('aria-pressed')) !== 'true') await draftDetailsToggle.click()
    const runDetails = window.locator('[data-conversation-details-panel]')
    await expect(runDetails).not.toContainText('Send a message to start an agent run.')
    await draftDetailsToggle.click()
    await header.getByRole('button', { name: 'Right panel', exact: true }).click()
    await expect(window.getByRole('complementary', { name: 'Right panel', exact: true })).toBeVisible()
    await header.getByRole('button', { name: 'Right panel', exact: true }).click()
    const newPrompt = newChat.getByRole('textbox', { name: 'Prompt', exact: true })
    await newPrompt.fill('Inspect this checkout')
    await expect(projectPicker).toHaveText('repository')
    await projectPicker.click()
    await window.getByRole('option', { name: /^No project/ }).click()
    await expectPromptValue(newPrompt, 'Inspect this checkout')
    if ((await draftDetailsToggle.getAttribute('aria-pressed')) !== 'true') await draftDetailsToggle.click()
    await expect(runDetails.getByText('Select a project to see workspace actions.', { exact: true })).toBeVisible()
    await draftDetailsToggle.click()
    await projectPicker.click()
    await window.getByRole('option', { name: /^Add project/ }).click()
    await launched.app.evaluate(({ dialog }, repository) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repository] })
    }, repository)
    await addProject.getByRole('button', { name: /^Open in / }).click()
    await expect(addProject).toHaveCount(0)
    await expect(projectPicker).toHaveText('repository')
    await expectPromptValue(newPrompt, 'Inspect this checkout')
    writeFileSync(join(repository, 'README.md'), 'Fixture repository\nDiff totals fixture line\n')
    await window.evaluate(() => globalThis.dispatchEvent(new Event('focus')))
    await window.setViewportSize({ width: 1900, height: 900 })
    if ((await draftDetailsToggle.getAttribute('aria-pressed')) !== 'true') await draftDetailsToggle.click()
    const draftBranch = runDetails.getByRole('combobox', { name: 'Branch', exact: true })
    await expect(draftBranch).toBeVisible()
    await runDetails.click({ button: 'right' })
    const detailsMenu = window.getByRole('menu')
    const workspaceItem = detailsMenu.getByRole('menuitemcheckbox', { name: 'Workspace', exact: true })
    await expect(workspaceItem).toHaveAttribute('aria-checked', 'true')
    await workspaceItem.click()
    await expect(runDetails.getByRole('button', { name: 'Files', exact: true })).toHaveCount(0)
    await window.reload()
    await expect(projectPicker).toHaveText('repository')
    await expect(runDetails.getByRole('button', { name: 'Files', exact: true })).toHaveCount(0)
    await runDetails.click({ button: 'right' })
    await expect(
      window.getByRole('menu').getByRole('menuitemcheckbox', { name: 'Workspace', exact: true }),
    ).toHaveAttribute('aria-checked', 'false')
    await window.getByRole('menuitem', { name: 'Reset to defaults', exact: true }).click()
    await expect(runDetails.getByRole('button', { name: 'Files', exact: true })).toBeVisible()
    await expect(runDetails.getByRole('button', { name: 'Diff', exact: true })).toBeVisible()
    await expect(runDetails.getByRole('group', { name: '1 additions, 0 deletions', exact: true })).toBeVisible()
    await window.screenshot({ path: test.info().outputPath('conversation-details-project.png') })

    const checkoutMode = runDetails.getByRole('button', { name: 'Checkout', exact: true })
    await expect(checkoutMode).toBeVisible()
    await expect
      .poll(() =>
        checkoutMode.evaluate(element => {
          const icon = element.querySelector('svg')?.getBoundingClientRect()
          const label = element.querySelector('span')?.getBoundingClientRect()
          return icon && label ? Math.abs(icon.y + icon.height / 2 - label.y - label.height / 2) : Infinity
        }),
      )
      .toBeLessThanOrEqual(2)
    await expect(newChat.getByRole('button', { name: 'Checkout: Current checkout', exact: true })).toBeVisible()
    await expect(draftBranch).toBeEnabled()
    await expect(draftBranch).toHaveText(/main|master/)
    const currentBranch = (await draftBranch.innerText()).trim()
    await draftBranch.click()
    const branchSearch = window.getByRole('combobox', { name: 'Search branches', exact: true })
    await expect(branchSearch).toBeVisible()
    await branchSearch.fill(currentBranch)
    const currentBranchOption = window.getByRole('option', { name: new RegExp(`^${currentBranch}\\b`) })
    await expect(currentBranchOption).toContainText('default')
    await expect(currentBranchOption).toContainText(/current branch/i)
    await expect(currentBranchOption).toHaveAttribute('data-checked', 'true')
    await expect(currentBranchOption.locator('svg.lucide-check')).toHaveCount(1)
    await expect(branchSearch.locator('xpath=ancestor::*[@data-slot="popover-content"]')).toHaveCSS('opacity', '1')
    await window.screenshot({ path: test.info().outputPath('conversation-branch-picker.png') })
    await branchSearch.press('Enter')
    await expect(branchSearch).toHaveCount(0)

    await checkoutMode.click()
    const checkoutMenu = window.getByRole('menu')
    await expect(checkoutMenu).toHaveCSS('opacity', '1')
    await expect(checkoutMenu.getByText('Workspace', { exact: true })).toBeVisible()
    await expect(checkoutMenu.getByRole('menuitemradio', { name: /^Current checkout/ })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    await window.screenshot({ path: test.info().outputPath('conversation-checkout-picker.png') })
    await checkoutMenu.getByRole('menuitemradio', { name: /^New worktree/ }).click()
    await expect(window.getByRole('menuitemradio')).toHaveCount(0)
    await expect(checkoutMode).toHaveText('New worktree')
    await expect(newChat.getByRole('button', { name: 'Checkout: New worktree', exact: true })).toBeVisible()
    await expect(runDetails.getByRole('button', { name: 'Diff', exact: true })).toHaveCount(0)
    await checkoutMode.click()
    await window
      .getByRole('menu')
      .getByRole('menuitemradio', { name: /^Current checkout/ })
      .click()
    await expect(window.getByRole('menuitemradio')).toHaveCount(0)
    await expect(checkoutMode).toHaveText('Current checkout')
    await expect(newChat.getByRole('button', { name: 'Checkout: Current checkout', exact: true })).toBeVisible()
    await expect(runDetails.getByRole('button', { name: 'Diff', exact: true })).toBeVisible()
    await expect(runDetails.getByRole('group', { name: '1 additions, 0 deletions', exact: true })).toBeVisible()
    await runDetails.click({ button: 'right' })
    const changesItem = window.getByRole('menu').getByRole('menuitemcheckbox', { name: 'Diff', exact: true })
    await changesItem.click()
    await expect(runDetails.getByRole('button', { name: 'Diff', exact: true })).toHaveCount(0)
    await window.getByRole('menuitem', { name: 'Reset to defaults', exact: true }).click()
    await expect(runDetails.getByRole('button', { name: 'Diff', exact: true })).toBeVisible()
    await runDetails.getByRole('button', { name: 'Diff', exact: true }).click()
    const rightPanel = window.getByRole('complementary', { name: 'Right panel', exact: true })
    await expect(rightPanel).toBeVisible()
    await expect(rightPanel.getByRole('tab', { name: 'Diff', exact: true })).toBeVisible()
    await runDetails.getByRole('button', { name: 'Pull requests', exact: true }).click()
    await expect(rightPanel.getByRole('tab', { name: 'Pull requests', exact: true })).toBeVisible()
    await header.getByRole('button', { name: 'Right panel', exact: true }).click()
    await draftDetailsToggle.click()
    await projectPicker.click()
    await window.getByRole('option', { name: /^No project/ }).click()
    await expect(projectPicker).toHaveText('No project')
    await projectPicker.click()
    await window.getByRole('combobox', { name: 'Search Projects', exact: true }).fill('repo')
    await window.getByRole('option', { name: 'repository', exact: true }).click()
    await window.screenshot({ path: test.info().outputPath('workspace-new-chat.png'), fullPage: true })
    await newPrompt.fill('@shared')
    const fileMenu = newChat.getByRole('listbox', { name: 'Files, models, and conversations', exact: true })
    const sameNameFiles = fileMenu.getByRole('option', { name: /^shared\.ts\b/ })
    await expect(sameNameFiles).toHaveCount(2)
    await fileMenu.screenshot({ path: test.info().outputPath('workspace-mention-results.png') })
    await sameNameFiles.filter({ hasText: 'server' }).click()
    await expect(newPrompt.locator('[data-composer-mention]')).toHaveAttribute('path', 'server/shared.ts')
    await newPrompt.fill('@wpi')
    await expect(fileMenu.getByRole('option', { name: 'WorkspacePromptInput.tsx', exact: true })).toBeVisible()
    await newPrompt.press('Escape')
    await expect(fileMenu).toHaveCount(0)
    await newPrompt.pressSequentially('n')
    await expect(fileMenu).toHaveCount(0)
    await newPrompt.press('End')
    await newPrompt.press('Space')
    await newPrompt.pressSequentially('@wpi')
    await expect(fileMenu.getByRole('option', { name: 'WorkspacePromptInput.tsx', exact: true })).toBeVisible()
    await fileMenu.getByRole('option', { name: 'WorkspacePromptInput.tsx', exact: true }).click()
    await expect(newPrompt.locator('[data-composer-mention]').last()).toHaveAttribute(
      'path',
      'WorkspacePromptInput.tsx',
    )
    await newPrompt.fill('/skill:rev')
    await expect(newChat.getByRole('option', { name: /^\/skill:review\b/ })).toBeVisible()
    await newPrompt.press('Tab')
    await expect(newPrompt.locator('[data-composer-skill]')).toHaveText('review')
    await expect(newChat.getByRole('list', { name: 'Attachments', exact: true })).toHaveCount(0)
    await newPrompt.fill('/mdl')
    await expect(newChat.getByRole('option', { name: /^\/model\b/ })).toBeVisible()
    await newPrompt.press('Escape')
    // Clear and retype the way a person does: a synthetic fill does not always reach the editor right after Escape.
    await newPrompt.press('ControlOrMeta+a')
    await newPrompt.press('Backspace')
    await expect(newPrompt).toHaveText('')
    await newPrompt.pressSequentially('/mod')
    await expect(newChat.getByRole('option', { name: /^\/model\b/ })).toBeVisible()
    await newPrompt.press('Enter')
    await window.getByRole('button', { name: 'Gemini CLI', exact: true }).click()
    await window.getByRole('option', { name: /^Default/ }).click()
    await window.keyboard.press('Escape')
    await expect(newChat.getByRole('button', { name: 'Agent and model', exact: true })).toContainText('Default model')
    await expect(newChat.getByRole('combobox', { name: 'Branch', exact: true })).toHaveText(/main|master/)
    await expect(newChat.getByRole('button', { name: 'Checkout: Current checkout', exact: true })).toBeVisible()
    await newPrompt.fill('@Fixture:Gemini')
    await expect(newChat.getByRole('option', { name: /^Fixture model/ })).toBeVisible()
    await newPrompt.press('Tab')
    // A model mention is a chip; its text stays `model:<connection>/<model>` for the agent.
    const modelChip = newPrompt.locator('[data-composer-model]')
    await expect(modelChip).toHaveCount(1)
    await expect(modelChip).toHaveAttribute('aria-label', /fixture-model/)
    await expect(newChat.getByRole('button', { name: 'Agent and model', exact: true })).toContainText('Default model')
    await newPrompt.fill('Inspect this checkout @READ')
    await expect(newChat.getByRole('option', { name: 'README.md', exact: true })).toBeVisible()
    await newPrompt.press('Enter')
    await expect(newPrompt).toContainText('README.md')
    await newPrompt.fill('Inspect this checkout\n@README.md $rev')
    await expect(newChat.getByRole('option', { name: /^\$review\b/ })).toBeVisible()
    await newPrompt.press('Tab')
    await expect(newPrompt).toContainText('review')
    await newChat.locator('input[type=file]').setInputFiles({
      name: 'context.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Attachment from the file picker'),
    })
    await expect(newPrompt.getByRole('button', { name: /^File attachment, context.txt,/ })).toBeVisible()
    await newPrompt.evaluate(input => {
      const clipboardData = new DataTransfer()
      clipboardData.items.add(
        new File(
          [
            Uint8Array.from(
              atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII='),
              value => value.charCodeAt(0),
            ),
          ],
          'pixel.png',
          { type: 'image/png' },
        ),
      )
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    })
    await expect(newPrompt.getByRole('button', { name: /^Image attachment, pixel.png,/ })).toBeVisible()
    await newPrompt.getByRole('button', { name: /^Image attachment, pixel.png,/ }).click()
    await expect(window.getByRole('dialog', { name: 'pixel.png', exact: true })).toBeVisible()
    await window
      .getByRole('dialog', { name: 'pixel.png', exact: true })
      .getByRole('button', { name: 'Close', exact: true })
      .click()
    await expect(window.getByRole('dialog', { name: 'pixel.png', exact: true })).toHaveCount(0)
    await expect(newPrompt.getByRole('button', { name: /^Image attachment, pixel.png,/ })).toBeVisible()
    await newPrompt.press('Escape')
    await newPrompt.press('Control+End')
    await expect(newPrompt.locator('[data-composer-attachment][data-selected="true"]')).toHaveCount(0)
    await expect
      .poll(() =>
        newPrompt.evaluate(element => {
          const selection = element.ownerDocument.getSelection()
          if (!selection?.isCollapsed || !selection.rangeCount || !element.contains(selection.anchorNode)) return false
          const remaining = selection.getRangeAt(0).cloneRange()
          remaining.setEnd(element, element.childNodes.length)
          return remaining.toString() === ''
        }),
      )
      .toBe(true)
    await newPrompt.press('Shift+Enter')
    await expect(newPrompt.locator('p')).toHaveCount(3)
    await expect(newPrompt.getByRole('button', { name: /^Image attachment, pixel.png,/ })).toBeVisible()
    await newPrompt.press('Enter')
    const composer = window.getByRole('region', { name: 'Conversation composer' })
    const composerLane = composer.locator('.max-w-chat')
    await expect(composer).toBeVisible()
    const createdTasks = await invokeRpc(window, 'workspace:listTasks', { projectId: draftTarget.projectId })
    if (!createdTasks.ok) throw new Error('Created chat unavailable')
    const startedTaskId = (createdTasks.value as { items: Array<{ id: string; title: string }> }).items.find(
      task => task.title === 'Inspect this checkout',
    )?.id
    if (!startedTaskId) throw new Error('Created chat unavailable')
    await expect(await invokeRpc(window, 'terminal:list', { taskId: startedTaskId })).toMatchObject({
      ok: true,
      value: { items: [expect.objectContaining({ terminalId: 'term-1', status: 'running' })] },
    })
    const adoptedTerminal = await invokeRpcStreamFirst(window, 'terminal:attach', {
      taskId: startedTaskId,
      terminalId: 'term-1',
    })
    expect(adoptedTerminal).toMatchObject({
      ok: true,
      value: { data: expect.stringContaining('WT_TERMINAL_ADOPTION') },
    })
    await expect(header).toHaveCount(1)
    await expect(header).toContainText('repository')
    await expect(header.getByRole('heading', { name: 'Inspect this checkout', exact: true })).toBeVisible()
    await expect(header.getByRole('button', { name: 'Terminal', exact: true })).toBeEnabled()
    const conversationDetailsToggle = header.getByRole('button', { name: 'Conversation details', exact: true })
    if ((await conversationDetailsToggle.getAttribute('aria-pressed')) !== 'true')
      await conversationDetailsToggle.click()
    await expect(runDetails.getByText('Task details', { exact: true })).toHaveCount(0)
    await expect(runDetails.getByText('Agent run details', { exact: true })).toHaveCount(0)
    await expect(runDetails.getByText('Submitted', { exact: true })).toHaveCount(0)
    await runDetails.click({ button: 'right' })
    await expect(window.getByRole('menuitemcheckbox', { name: 'Agent runs', exact: true })).toHaveCount(0)
    await window.keyboard.press('Escape')
    await expect(runDetails.getByRole('button', { name: 'Files', exact: true })).toBeVisible()
    await expect(runDetails.getByRole('combobox', { name: 'Branch', exact: true })).toBeDisabled()
    const detailsScroller = runDetails.locator('[data-slot="scroll-area-viewport"]')
    await expect.poll(() => detailsScroller.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    await expect(runDetails.getByRole('button', { name: 'Diff', exact: true })).toBeVisible()
    await expect(runDetails.getByRole('button', { name: 'Pull requests', exact: true })).toBeVisible()
    await window.screenshot({ path: test.info().outputPath('conversation-details-task.png') })
    await conversationDetailsToggle.click()
    const prompt = composer.getByRole('textbox', { name: 'Prompt', exact: true })
    await expect
      .poll(() =>
        composerLane.evaluate(element => {
          const bounds = element.getBoundingClientRect()
          const parent = element.parentElement?.getBoundingClientRect()
          return {
            width: bounds.width,
            maxWidth: getComputedStyle(element).maxWidth,
            centered: parent ? Math.abs(bounds.left + bounds.width / 2 - (parent.left + parent.width / 2)) < 2 : false,
          }
        }),
      )
      .toMatchObject({ maxWidth: '736px', centered: true })
    await expectPromptValue(prompt, '')
    const requests = window.getByRole('region', { name: 'Approvals and questions' })
    await expect(requests.getByText('Inspect checkout status', { exact: true }).first()).toBeVisible()
    await expect(requests.getByRole('button', { name: 'Inspect once', exact: true })).toBeEnabled()
    await expect(requests.getByRole('button', { name: 'Skip inspection', exact: true })).toBeEnabled()
    await expect(requests.getByRole('button', { name: 'Inspect once', exact: true })).toHaveAttribute(
      'aria-description',
      'One request only',
    )
    await expect(requests.getByText('git status --short', { exact: true })).toBeVisible()
    await window.screenshot({ path: test.info().outputPath('approval-request.png') })
    await requests.getByRole('button', { name: 'More options', exact: true }).click()
    await expect(window.getByRole('menuitem', { name: 'Always inspect', exact: true })).toBeEnabled()
    await window.keyboard.press('Escape')
    await prompt.fill('/fixture-')
    await expect(composer.getByRole('option', { name: /^\/fixture-check\b/ })).toBeVisible()
    await prompt.press('Enter')
    await expect(prompt.getByRole('button', { name: 'Command fixture-check. Show details', exact: true })).toBeVisible()
    await prompt.fill('Queued work to cancel')
    await prompt.press('Enter')
    const queue = composer.getByRole('list', { name: 'Queued prompts' })
    await expect(queue.getByText('Queued work to cancel', { exact: true })).toBeVisible()
    await queue.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(queue).toHaveCount(0)
    await composer.getByRole('button', { name: 'Agent and model', exact: true }).click()
    await window.getByRole('option', { name: 'Fixture model', exact: true }).click()
    await window
      .getByRole('radiogroup', { name: 'Effort', exact: true })
      .getByRole('radio', { name: 'High', exact: true })
      .click()
    await window.getByRole('button', { name: 'Agent: General', exact: true }).click()
    await window.getByRole('menuitemradio', { name: 'Reviewer', exact: true }).click()
    const modeControl = window.getByRole('button', { name: 'Mode: Code', exact: true })
    await modeControl.focus()
    await modeControl.press('ArrowRight')
    await expect(window.getByRole('menuitemradio', { name: 'Code', exact: true })).toBeFocused()
    await window.keyboard.press('ArrowLeft')
    await expect(modeControl).toBeFocused()
    await expect(window.getByRole('menuitemradio')).toHaveCount(0)
    await modeControl.click()
    await window.getByRole('menuitemradio', { name: 'Plan', exact: true }).click()
    await expect(window.getByRole('button', { name: 'Mode: Plan', exact: true })).toBeVisible()
    await window.keyboard.press('Escape')
    await expect(composer.getByRole('combobox', { name: 'Branch', exact: true })).toBeVisible()
    await prompt.fill('Queued work to dispatch ')
    await composer.locator('input[type=file]').setInputFiles([
      { name: 'notes.txt', mimeType: 'text/plain', buffer: readFileSync(join(repository, 'notes.txt')) },
      { name: 'queued.pdf', mimeType: 'application/pdf', buffer: pdfFixture() },
      {
        name: 'queued.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=',
          'base64',
        ),
      },
    ])
    await expect(composer.getByRole('button', { name: /^File attachment, notes.txt,/ })).toBeVisible()
    await expect(prompt.locator('[data-prompt-file-chip]')).toHaveCount(3)
    await expect(composer.locator('[aria-busy="true"]')).toHaveCount(0)
    await prompt.press('Enter')
    await expect(queue.getByText('Queued work to dispatch', { exact: false })).toBeVisible()
    await expect(queue.locator('[data-prompt-file-chip]')).toHaveCount(3)
    await expect(queue).not.toContainText('attachment:')
    await queue.getByRole('button', { name: /^File attachment, notes.txt,/ }).click()
    const queuedText = window.getByRole('dialog', { name: 'notes.txt', exact: true })
    await expect(queuedText).toContainText('Original attached notes')
    await queuedText.getByRole('button', { name: 'Close', exact: true }).click()
    await queue.getByRole('button', { name: /^File attachment, queued.pdf,/ }).click()
    const queuedPdf = window.getByRole('dialog', { name: 'queued.pdf', exact: true })
    await expect(queuedPdf.locator('.textLayer')).toContainText('First page')
    await queuedPdf.getByRole('button', { name: 'Close', exact: true }).click()
    await queue.getByRole('button', { name: 'Preview queued.png', exact: true }).click()
    const queuedImage = window.getByRole('dialog', { name: 'queued.png', exact: true })
    await expect(queuedImage.getByRole('img', { name: 'queued.png', exact: true })).toBeVisible()
    await queuedImage.getByRole('button', { name: 'Close', exact: true }).click()
    writeFileSync(join(repository, 'notes.txt'), 'Changed after queueing')
    await prompt.fill('Keep this draft during navigation')
    await prompt.evaluate(input => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File(['Draft context'], 'draft-context.txt', { type: 'text/plain' }))
      input.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
    })
    await expect(composer.getByRole('button', { name: /^File attachment, draft-context.txt,/ })).toBeVisible()
    await header.getByRole('button', { name: 'Terminal', exact: true }).click()
    await expect(window.locator('[data-terminal-owner="drawer"]')).toBeVisible()
    await window.getByRole('button', { name: 'New chat', exact: true }).click()
    await expectPromptValue(newPrompt, '')
    await newPrompt.fill('@Inspect')
    await expect(newChat.getByRole('option', { name: /^Inspect this checkout/ })).toBeVisible()
    await newPrompt.press('Tab')
    await expect(newPrompt.locator('[data-composer-reference]')).toContainText('Inspect this checkout')
    await newPrompt.fill('Independent second draft')
    // A chat dragged from the sidebar drops into the composer as a chat chip, after the text already there.
    const chatDrag = await window.evaluateHandle(() => new DataTransfer())
    await window
      .getByRole('button', { name: /^Inspect this checkout,/ })
      .dispatchEvent('dragstart', { dataTransfer: chatDrag })
    await newPrompt.dispatchEvent('dragover', { dataTransfer: chatDrag })
    await newPrompt.dispatchEvent('drop', { dataTransfer: chatDrag })
    await expect(newPrompt.locator('[data-composer-reference]')).toContainText('Inspect this checkout')
    await expect(newPrompt).toContainText('Independent second draft')
    await newPrompt.fill('Independent second draft')
    await window.getByRole('button', { name: /^Inspect this checkout,/ }).click()
    await expect(prompt).toContainText('Keep this draft during navigation')
    await window.setViewportSize({ width: 1900, height: 900 })
    await window.reload()
    await expect(prompt).toContainText('Keep this draft during navigation')
    await expect(window.locator('[data-conversation-details-panel]')).toHaveCount(0)
    await queue.getByRole('button', { name: /^File attachment, queued.pdf,/ }).click()
    await expect(queuedPdf.locator('.textLayer')).toContainText('First page')
    await queuedPdf.getByRole('button', { name: 'Close', exact: true }).click()
    await queue.getByRole('button', { name: /^File attachment, notes.txt,/ }).click()
    await expect(queuedText).toContainText('Original attached notes')
    await queuedText.getByRole('button', { name: 'Close', exact: true }).click()
    const restoredTerminal = window.locator('[data-terminal-owner="drawer"]')
    await expect(restoredTerminal).toBeVisible()
    const restoredInput = restoredTerminal.locator('.xterm-helper-textarea').first()
    await restoredInput.pressSequentially('echo WT_TERMINAL_RETURN')
    await restoredInput.press('Enter')
    await expect
      .poll(async () => {
        const frame = await invokeRpcStreamFirst(window, 'terminal:attach', {
          taskId: startedTaskId,
          terminalId: 'term-1',
        })
        return frame.ok ? ((frame.value as { data?: string }).data ?? '') : ''
      })
      .toContain('WT_TERMINAL_RETURN')
    const restoredHistory = await invokeRpcStreamFirst(window, 'terminal:attach', {
      taskId: startedTaskId,
      terminalId: 'term-1',
    })
    expect(restoredHistory).toMatchObject({
      ok: true,
      value: { data: expect.stringContaining('WT_TERMINAL_ADOPTION') },
    })
    if (!restoredHistory.ok) throw new Error('Restored terminal unavailable')
    expect((restoredHistory.value as { data: string }).data).not.toContain('[?1;2c')
    await header.getByRole('button', { name: 'Terminal', exact: true }).click()
    await expect(composer.getByRole('button', { name: /^File attachment, draft-context.txt,/ })).toBeVisible()
    await composer.getByRole('button', { name: 'Remove draft-context.txt', exact: true }).click()
    await expect(requests.getByRole('button', { name: 'Inspect once', exact: true })).toBeEnabled()
    await expect(queue.getByText('Queued work to dispatch', { exact: false })).toBeVisible()
    await requests.getByRole('button', { name: 'Inspect once', exact: true }).click()
    await expect(
      window
        .getByRole('region', { name: 'Messages', exact: true })
        .getByText('Checkout inspection finished.', { exact: true }),
    ).toBeVisible()
    await expect(queue).toHaveCount(0)
    const messages = window.getByRole('region', { name: 'Messages', exact: true })
    await expect(messages.getByText('Queued work to dispatch', { exact: false })).toBeVisible()
    await expect(messages.getByText('(empty response)', { exact: true })).toHaveCount(0)
    await window.screenshot({ path: test.info().outputPath('workspace-chat-desktop.png'), fullPage: true })
    await expect(requests.getByRole('button', { name: 'Inspect once', exact: true })).toBeEnabled()
    await composer.getByRole('button', { name: 'Stop Run', exact: true }).click()
    await expect(composer.getByRole('button', { name: 'Stop Run', exact: true })).toHaveCount(0)
    await expect(prompt).toContainText('Keep this draft during navigation')
    await window.getByRole('button', { name: 'New chat', exact: true }).click()
    await expectPromptValue(newPrompt, 'Independent second draft')
    await expect(projectPicker).toHaveText('No project')
    await newChat.getByRole('button', { name: 'Agent and model', exact: true }).click()
    await window.getByRole('button', { name: 'Gemini CLI', exact: true }).click()
    await window.getByRole('option', { name: /^Default/ }).click()
    await window.keyboard.press('Escape')
    await expect(newChat.getByRole('button', { name: 'Agent and model', exact: true })).toContainText('Default model')
    await expect(newChat.getByRole('button', { name: 'Permissions: Supervised', exact: true })).toBeVisible()
    await newPrompt.fill('Discuss without a project')
    await newPrompt.press('Enter')
    await expect(window.getByRole('heading', { name: 'Discuss without a project', exact: true })).toBeVisible()
    await expect(requests.getByRole('button', { name: 'Skip inspection', exact: true })).toBeEnabled()
    await requests.getByRole('button', { name: 'Skip inspection', exact: true }).click()
    await expect(composer.getByRole('button', { name: 'Stop Run', exact: true })).toHaveCount(0)
    await prompt.fill('Continue this conversation')
    await prompt.press('Enter')
    await expectPromptValue(prompt, '')
    await expect(requests.getByRole('button', { name: 'Skip inspection', exact: true })).toBeEnabled()
    await requests.getByRole('button', { name: 'Skip inspection', exact: true }).click()
    expect(await window.evaluate(() => sessionStorage.getItem('unconfirmed-message-seen'))).toBeNull()
    expect(await invokeRpc(window, 'workspace:listProjects', {})).toMatchObject({
      ok: true,
      value: { items: expect.arrayContaining([expect.objectContaining({ name: 'No project', isScratch: true })]) },
    })
    await window.reload()
    await expect(window.getByRole('heading', { name: 'Discuss without a project', exact: true })).toBeVisible()
    await window.setViewportSize({ width: 720, height: 800 })
    await expect(prompt).toBeInViewport()
    const latestInspectionMessage = messages.getByText('Checkout inspection finished.', { exact: true }).last()
    await expect(latestInspectionMessage).toBeVisible()
    await expect(latestInspectionMessage).toBeInViewport()
    await expect(messages.getByText('(empty response)', { exact: true })).toHaveCount(0)
    await window.evaluate(
      () =>
        new Promise<void>(resolve => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        }),
    )
    const messageInsideTimeline = await latestInspectionMessage.evaluate(element => {
      const row = element.closest('[data-message-id]')
      const region = element.closest('[aria-label="Messages"]')
      if (!row || !region) return false
      const rowBounds = row.getBoundingClientRect()
      const regionBounds = region.getBoundingClientRect()
      return rowBounds.bottom > regionBounds.top && rowBounds.top < regionBounds.bottom
    })
    expect(messageInsideTimeline).toBe(true)
    await expect
      .poll(() =>
        composerLane.evaluate(element => {
          const bounds = element.getBoundingClientRect()
          const parent = element.parentElement?.getBoundingClientRect()
          return {
            width: bounds.width,
            parentWidth: parent?.width ?? 0,
            centered: parent ? Math.abs(bounds.left + bounds.width / 2 - (parent.left + parent.width / 2)) < 2 : false,
          }
        }),
      )
      .toMatchObject({ centered: true })
    const narrowLane = await composerLane.evaluate(element => ({
      width: element.getBoundingClientRect().width,
      parentWidth: element.parentElement?.getBoundingClientRect().width ?? 0,
    }))
    expect(narrowLane.width).toBeLessThanOrEqual(narrowLane.parentWidth)
    const latestUserMessage = messages.getByRole('article', { name: 'User message', exact: true }).filter({
      has: window.getByText('Continue this conversation', { exact: true }),
    })
    await expect(latestUserMessage).toBeInViewport()
    const userMessageBounds = await latestUserMessage.boundingBox()
    const userTextBounds = await latestUserMessage.locator('.watchtower-markdown').boundingBox()
    if (!userMessageBounds || !userTextBounds) throw new Error('User message geometry unavailable')
    expect(userMessageBounds.height).toBeLessThanOrEqual(userTextBounds.height + 20)
    await latestUserMessage.hover()
    const copyMessage = latestUserMessage.getByRole('button', { name: 'Copy message', exact: true })
    await expect(copyMessage.locator('..')).toHaveCSS('opacity', '1')
    await prompt.hover()
    await copyMessage.focus()
    await expect(copyMessage).toBeFocused()
    await expect(copyMessage.locator('..')).toHaveCSS('opacity', '1')
    expect((await latestUserMessage.boundingBox())?.height).toBe(userMessageBounds.height)
    await prompt.focus()
    await expect(copyMessage.locator('..')).toHaveCSS('opacity', '0')
    await window.screenshot({ path: test.info().outputPath('workspace-controls.png'), fullPage: true })
    const records = readFileSync(protocolLog, 'utf8')
      .trim()
      .split('\n')
      .map(
        line =>
          JSON.parse(line) as {
            kind: string
            result?: unknown
            prompt?: Array<{ type: string; text?: string; data?: string }>
            sessionId?: string
          },
      )
    const sentPrompts = records.filter(record => record.kind === 'prompt')
    expect(sentPrompts).toHaveLength(4)
    expect(sentPrompts[1].sessionId).toBe(sentPrompts[0].sessionId)
    expect(sentPrompts[3].sessionId).toBe(sentPrompts[2].sessionId)
    expect(sentPrompts[0].prompt).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'image', data: expect.any(String) }),
        expect.objectContaining({ type: 'text', text: expect.stringContaining('Fixture repository') }),
        expect.objectContaining({
          type: 'text',
          text: expect.stringContaining('Check the tests before suggesting a fix.'),
        }),
        expect.objectContaining({ type: 'text', text: expect.stringContaining('Attachment from the file picker') }),
      ]),
    )
    expect(sentPrompts[1].prompt).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'text', text: expect.stringContaining('Original attached notes') }),
      ]),
    )
    expect(JSON.stringify(sentPrompts[1])).not.toContain('Changed after queueing')
    expect(records.filter(record => record.kind === 'decision')).toContainEqual({
      kind: 'decision',
      result: { outcome: { outcome: 'selected', optionId: 'fixture-read-once' } },
    })
    expect(records.filter(record => record.kind === 'cancel')).toHaveLength(1)
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'session/set_mode', params: expect.objectContaining({ modeId: 'plan' }) }),
        expect.objectContaining({
          kind: 'session/set_config_option',
          params: expect.objectContaining({ configId: 'effort', value: 'high' }),
        }),
        expect.objectContaining({
          kind: 'session/set_config_option',
          params: expect.objectContaining({ configId: 'agent', value: 'reviewer' }),
        }),
        expect.objectContaining({
          kind: 'session/set_model',
          params: expect.objectContaining({ modelId: 'fixture-model' }),
        }),
      ]),
    )
    expect(launched.pageErrors).toEqual([])
    await launched.close()
    launched = undefined
  } finally {
    if (launched?.pageErrors.length)
      await test.info().attach('renderer-errors', {
        body: launched.pageErrors.map(error => error.stack ?? error.message).join('\n'),
        contentType: 'text/plain',
      })
    await launched?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
