import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { expect, test } from '@playwright/test'

import { dismissOnboarding, launchApp } from './app'
import { switchVertical } from './verticals'

async function seedClaudeHistory(profile: string): Promise<void> {
  const root = join(profile, 'compare-projects')
  const projects = [
    { id: 'client', cwd: join(root, 'client', 'src'), models: ['claude-opus-4-1', 'claude-sonnet-4-5'] },
    { id: 'server', cwd: join(root, 'server', 'src'), models: ['claude-haiku-4-5'] },
  ]
  for (const { id, cwd, models } of projects) {
    const sessions = join(profile, 'isolated-claude-config', 'projects', id)
    await mkdir(sessions, { recursive: true })
    await mkdir(cwd, { recursive: true })
    const common = { sessionId: `compare-${id}`, cwd, timestamp: new Date().toISOString() }
    const entries = models.flatMap((model, index) => [
      { ...common, type: 'user', uuid: `u${index}`, message: { role: 'user', content: `Task ${index}` } },
      {
        ...common,
        type: 'assistant',
        uuid: `a${index}`,
        parentUuid: `u${index}`,
        message: {
          id: `${id}-${index}`,
          role: 'assistant',
          model,
          content: [{ type: 'text', text: 'Done.' }],
          usage: { input_tokens: 1000, output_tokens: 500 },
        },
      },
    ])
    await writeFile(join(sessions, `compare-${id}.jsonl`), entries.map(entry => `${JSON.stringify(entry)}\n`).join(''))
  }
}

test('Compare narrows its models to one of two projects with the same name', async () => {
  const { window, pageErrors, close } = await launchApp(undefined, seedClaudeHistory)
  try {
    await dismissOnboarding(window)
    await switchVertical(window, 'Analytics')
    await window.getByRole('button', { name: 'Compare', exact: true }).click()

    const picker = window.getByRole('combobox', { name: 'Project', exact: true })
    const firstModel = window.getByRole('combobox', { name: 'First model' })
    await expect(picker).toHaveText('All projects')
    await expect(firstModel).toBeVisible()
    await firstModel.click()
    await expect(window.getByRole('option', { name: /Haiku/ })).toBeVisible()
    await window.keyboard.press('Escape')

    await picker.click()
    await expect(window.getByRole('option', { name: /src/ })).toHaveCount(2)
    await window.screenshot({ path: 'test-results/compare-project-picker.png' })
    await window.getByPlaceholder('Search projects…').fill('client')
    await window.getByRole('option', { name: /src/ }).click()
    await expect(picker).toHaveText('src')
    await firstModel.click()
    await expect(window.getByRole('option')).toHaveText([/Opus/, /Sonnet/])
    await window.keyboard.press('Escape')
    await window.screenshot({ path: 'test-results/compare-one-project.png' })

    await picker.click()
    await window.getByPlaceholder('Search projects…').fill('server')
    await window.getByRole('option', { name: /src/ }).click()
    await expect(window.getByText('Need at least two models with usage for src in this range')).toBeVisible()
    // The popup keeps its last search until its close transition ends.
    await expect(window.getByPlaceholder('Search projects…')).toBeHidden()

    await picker.click()
    await window.getByRole('option', { name: /All projects/ }).click()
    await expect(firstModel).toBeVisible()
    expect(pageErrors).toEqual([])
  } finally {
    await close()
  }
})
