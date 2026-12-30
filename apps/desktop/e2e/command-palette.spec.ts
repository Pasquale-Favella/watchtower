import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { expect, test } from '@playwright/test'
import { build } from 'vite'

import { dismissOnboarding, launchApp, withApp } from './app'
import { switchVertical } from './verticals'

test('palette opens, filters, and navigates to Models', async () => {
  await withApp(async ({ window }) => {
    await test.step('dismiss first-run onboarding', () => dismissOnboarding(window))
    await switchVertical(window, 'Analytics')

    const input = window.getByRole('combobox', { name: 'Search commands' })
    await test.step('open command palette', async () => {
      await window.keyboard.press('ControlOrMeta+k')
      await expect(input).toBeVisible()
    })

    const row = window.getByRole('option', { name: /^Models/ })
    await test.step('filter for Models', async () => {
      await input.fill('Models')
      await expect(row).toBeVisible()
    })

    await test.step('navigate to Models', async () => {
      await input.press('Enter')
      await expect(window.getByRole('dialog')).toBeHidden()
      await expect(window.getByRole('tab', { name: 'By model' })).toBeVisible({ timeout: 30_000 })
    })
  })
})

test('the Workspace palette opens older chats and runs chat commands', async () => {
  test.setTimeout(180_000)
  const directory = mkdtempSync(join(resolve('.'), '.watchtower-palette-'))
  let launched: Awaited<ReturnType<typeof launchApp>> | undefined
  try {
    await build({
      configFile: false,
      resolve: { alias: { '@': resolve('src') } },
      logLevel: 'error',
      build: {
        ssr: resolve('e2e/fixtures/workspace-sidebar-chats-seed.ts'),
        outDir: join(directory, 'seed'),
        emptyOutDir: true,
        rollupOptions: { output: { format: 'es', entryFileNames: 'seed.mjs' } },
      },
    })
    const seed = (await import(
      pathToFileURL(join(directory, 'seed/seed.mjs')).href
    )) as typeof import('./fixtures/workspace-sidebar-chats-seed')
    launched = await launchApp(directory, profile => seed.seedSidebarChats(profile, directory))
    const { window } = launched
    await dismissOnboarding(window)
    await window.setViewportSize({ width: 1280, height: 800 })
    await switchVertical(window, 'Workspace')

    const input = window.getByRole('combobox', { name: 'Search commands' })
    const open = async () => {
      await window.keyboard.press('ControlOrMeta+k')
      await expect(input).toBeFocused()
    }

    await test.step('the first list leads with recent chats', async () => {
      await open()
      const recent = window.getByRole('option', { name: new RegExp(`^${seed.ATTENTION_CHAT}`) })
      await expect(recent).toHaveAttribute('aria-selected', 'true')
      await expect(window.getByRole('option').first()).toHaveAccessibleName(new RegExp(`^${seed.ATTENTION_CHAT}`))
      await window.screenshot({ path: test.info().outputPath('palette-workspace.png') })
    })

    await test.step('a search opens a chat the sidebar has not loaded', async () => {
      await input.fill('ready chat 7')
      const chat = window.getByRole('option', { name: /^Ready chat 7 / })
      await expect(chat).toHaveAttribute('aria-selected', 'true')
      await window.screenshot({ path: test.info().outputPath('palette-workspace-search.png') })
      await input.press('Enter')
      await expect(window.getByRole('dialog')).toBeHidden()
      await expect(window.getByRole('heading', { name: 'Ready chat 7', exact: true })).toBeVisible()
    })

    await test.step('closing gives the focus back to the prompt', async () => {
      const prompt = window.getByRole('region', { name: 'Main conversation' }).locator('[contenteditable="true"]')
      await prompt.click()
      await expect(prompt).toBeFocused()
      await open()
      await input.press('Escape')
      await expect(prompt).toBeFocused()
      await open()
      await window.keyboard.press('ControlOrMeta+k')
      await expect(prompt).toBeFocused()
    })

    await test.step('chat commands act on the chat on screen', async () => {
      await open()
      await window.screenshot({ path: test.info().outputPath('palette-workspace-chat.png') })
      await input.fill('toggle right')
      await input.press('Enter')
      await expect(window.getByRole('button', { name: 'Right panel', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
    })

    await test.step('a new chat starts from the project list, and Backspace goes back', async () => {
      await open()
      await input.fill('new chat in project')
      await input.press('Enter')
      const projects = window.getByRole('combobox', { name: 'New chat in project' })
      await expect(projects).toBeFocused()
      await expect(window.getByRole('option', { name: 'Chats fixture' })).toBeVisible()
      await window.screenshot({ path: test.info().outputPath('palette-workspace-projects.png') })
      await window.keyboard.press('Shift+Tab')
      await expect(window.getByRole('button', { name: 'Back', exact: true })).toBeFocused()
      await window.keyboard.press('Enter')
      await expect(input).toBeFocused()
      await input.press('Enter')
      await expect(projects).toBeFocused()
      await projects.press('Backspace')
      await expect(input).toHaveValue('new chat in project')
      await input.press('Enter')
      await expect(projects).toBeFocused()
      await projects.press('Enter')
      await expect(window.getByRole('heading', { name: 'New chat', exact: true })).toBeVisible()
    })

    await test.step('a palette reopened right after closing starts on the first list', async () => {
      await open()
      await input.fill('new chat in project')
      await input.press('Enter')
      await expect(window.getByRole('combobox', { name: 'New chat in project' })).toBeFocused()
      await window.keyboard.press('ControlOrMeta+k')
      await open()
      await input.press('Escape')
      await expect(window.getByRole('dialog')).toBeHidden()
    })

    await test.step('the palette reaches the other vertical', async () => {
      await open()
      await input.fill('analytics')
      await input.press('Enter')
      // The first visit opens the tour.
      await expect(window.getByRole('dialog', { name: 'Every agent. One dashboard.' })).toBeVisible()
      await window.getByRole('button', { name: 'Skip', exact: true }).click()
      await expect(window.getByRole('button', { name: 'Switch application, Analytics' })).toBeVisible()
    })
  } finally {
    await launched?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
