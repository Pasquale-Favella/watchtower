import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { expect, test } from '@playwright/test'

import { dismissOnboarding, launchApp } from './app'
import { switchVertical } from './verticals'

const PULL_REQUEST = 'https://git.unknown.invalid/acme/app/pull/12'

async function seedClaudeHistory(profile: string): Promise<void> {
  const sessions = join(profile, 'isolated-claude-config', 'projects', 'acme-app')
  const skill = join(profile, 'isolated-home', '.claude', 'skills', 'release-notes')
  const cwd = join(profile, 'provider-fixtures', 'workspace', 'packaged-project')
  await mkdir(sessions, { recursive: true })
  await mkdir(skill, { recursive: true })
  await writeFile(join(skill, 'SKILL.md'), '---\nname: release-notes\ndescription: Writes release notes\n---\n')
  const common = { sessionId: 'claude-pull-request', cwd, timestamp: new Date().toISOString() }
  const entries = [
    { ...common, type: 'user', uuid: 'u1', message: { role: 'user', content: `Review ${PULL_REQUEST}` } },
    {
      ...common,
      type: 'assistant',
      uuid: 'a1',
      parentUuid: 'u1',
      message: {
        id: 'msg-1',
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        content: [{ type: 'text', text: 'Reviewed.' }],
        usage: { input_tokens: 1000, output_tokens: 500 },
      },
    },
  ]
  await writeFile(
    join(sessions, 'claude-pull-request.jsonl'),
    entries.map(entry => JSON.stringify(entry)).join('\n') + '\n',
  )
}

test('Analytics checks a pull request on request and hands a setup finding to a new chat', async () => {
  const { window, pageErrors, close } = await launchApp(undefined, seedClaudeHistory)
  try {
    await dismissOnboarding(window)
    await switchVertical(window, 'Analytics')

    await window.getByRole('button', { name: 'Pull requests', exact: true }).click()
    await window.getByRole('button', { name: /acme\/app#12/ }).click()
    const status = window.getByRole('group', { name: 'Forge status' })
    await expect(status.getByRole('alert')).toHaveCount(0)
    await status.getByRole('button', { name: 'Check status' }).click()
    await expect(status.getByRole('alert')).toContainText('not on a supported forge')
    await window.screenshot({ path: 'test-results/pull-request-status.png' })

    await window.getByRole('button', { name: 'Optimize', exact: true }).click()
    await window.getByRole('button', { name: /skill.* without observed use/ }).click()
    await window.screenshot({ path: 'test-results/optimize-setup-finding.png' })
    await window.getByRole('button', { name: 'Open in new chat' }).click()
    await expect(window.getByRole('main', { name: 'Agent workspace' })).toContainText('release-notes')
    await window.screenshot({ path: 'test-results/optimize-new-chat.png' })
    expect(pageErrors).toEqual([])
  } finally {
    await close()
  }
})
