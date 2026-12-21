import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { expect, test } from '@playwright/test'
import { workspaceProjectRegistrationSchema } from '@watchtower/shared/schemas/workspace-projects'
import * as Schema from 'effect/Schema'

import { dismissOnboarding, launchApp } from './app'
import { invokeRpc, invokeRpcStreamFirst } from './rpc-probe'
import { switchVertical } from './verticals'

test('workspace opens by default, persists project and task across reload, and closes cleanly', async () => {
  const directory = mkdtempSync(join(resolve('.'), '.watchtower-workspace-'))
  const repository = join(directory, 'repository')
  let launched: Awaited<ReturnType<typeof launchApp>> | undefined
  try {
    execFileSync('git', ['init', repository], { stdio: 'pipe' })
    writeFileSync(join(repository, 'README.md'), 'Workspace integration fixture\n')
    execFileSync('git', ['add', '.'], { cwd: repository, stdio: 'pipe' })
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
      {
        cwd: repository,
        stdio: 'pipe',
      },
    )
    launched = await launchApp(directory)
    const { app, window, pageErrors } = launched
    await dismissOnboarding(window)
    const profile = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'))
    const shutdownLog = join(directory, 'shutdown.jsonl')
    await app.evaluate(({ app: electronApp }, destination) => {
      const fs = process.getBuiltinModule('fs')
      const path = process.getBuiltinModule('path')
      const logDirectory = path.join(electronApp.getPath('userData'), 'logs')
      electronApp.once('will-quit', () => {
        const records = fs
          .readdirSync(logDirectory)
          .filter(name => name.startsWith('operational'))
          .map(name => fs.readFileSync(path.join(logDirectory, name), 'utf8'))
        fs.writeFileSync(destination, records.join('\n'))
      })
    }, shutdownLog)
    expect(existsSync(join(profile, 'ledger.db'))).toBe(true)
    await expect(window.getByRole('main', { name: 'Agent workspace' })).toBeVisible()
    await expect
      .poll(() => invokeRpc(window, 'workspace:status'))
      .toMatchObject({
        ok: true,
        value: { protocolVersion: 1, state: 'ready', highWatermark: 0 },
      })
    expect(existsSync(join(profile, 'workspace.db'))).toBe(true)

    const registration = { commandId: randomUUID(), path: repository, name: 'Workspace fixture' }
    const registered = await invokeRpc(window, 'workspace:registerProject', registration)
    expect(registered).toMatchObject({ ok: true, value: { commandId: registration.commandId, replayed: false } })
    if (!registered.ok) throw new Error('Project registration failed')
    const { project } = Schema.decodeUnknownSync(workspaceProjectRegistrationSchema)(registered.value)
    expect(existsSync(join(profile, 'workspace.db'))).toBe(true)
    const task = {
      commandId: randomUUID(),
      projectId: project.id,
      title: 'Verify workspace composition',
      description: 'No inference required.',
    }
    const created = await invokeRpc(window, 'workspace:createTask', task)
    expect(created).toMatchObject({ ok: true, value: { commandId: task.commandId, replayed: false } })
    const projects = await invokeRpc(window, 'workspace:listProjects', {})
    expect(projects).toMatchObject({
      ok: true,
      value: { total: 1, items: [{ id: project.id, name: registration.name }] },
    })
    const tasks = await invokeRpc(window, 'workspace:listTasks', { projectId: project.id })
    expect(tasks).toMatchObject({ ok: true, value: { total: 1, items: [{ title: task.title }] } })
    expect(await invokeRpcStreamFirst(window, 'workspace:events', { afterSequence: 0 })).toMatchObject({
      ok: true,
      value: {
        protocolVersion: 1,
        _tag: 'Snapshot',
        throughSequence: 0,
        page: { events: [], highWatermark: 0, hasMore: false },
      },
    })

    await window.reload()
    await expect(window.getByRole('main', { name: 'Agent workspace' })).toBeVisible()
    expect(await invokeRpc(window, 'workspace:listProjects', {})).toEqual(projects)
    expect(await invokeRpc(window, 'workspace:listTasks', { projectId: project.id })).toEqual(tasks)
    expect(await invokeRpc(window, 'workspace:registerProject', registration)).toMatchObject({
      ok: true,
      value: { commandId: registration.commandId, replayed: true, project: { id: project.id } },
    })
    await switchVertical(window, 'Workspace')
    await expect(window.getByRole('main', { name: 'Agent workspace' })).toBeVisible()
    await window.getByRole('button', { name: 'Add project', exact: true }).click()
    const addProject = window.getByRole('dialog', { name: 'Add project' })
    await expect(addProject).toBeVisible()
    await addProject.getByRole('option', { name: /^Local folder/ }).click()
    await addProject.getByRole('combobox', { name: 'Project folder', exact: true }).fill(repository)
    await addProject.getByRole('button', { name: /^Add \(/ }).click()
    await expect(window.locator('[data-sonner-toast]').filter({ hasText: 'Using the existing Project' })).toBeVisible()
    const sidebar = window.getByRole('region', { name: 'Chats', exact: true })
    const taskRow = sidebar.getByRole('button', { name: /^Verify workspace composition, Workspace fixture,/ })
    // `has` resolves inside each candidate section, so its locator cannot start from the sidebar.
    const taskSection = sidebar
      .getByRole('region')
      .filter({ has: window.getByRole('button', { name: /^Verify workspace composition, Workspace fixture,/ }) })
    const sectionToggle = taskSection.getByRole('button', { name: /^(Expand|Collapse) / })
    await taskRow.click()
    await expect(window.getByRole('heading', { name: task.title, exact: true })).toBeVisible()
    await expect(window.getByRole('region', { name: 'Conversation history', exact: true })).toContainText(
      'Send a message to start the conversation.',
    )
    // Sidebar refreshes must not override a status section the user explicitly collapsed.
    await sectionToggle.click()
    await expect(sectionToggle).toHaveAttribute('aria-expanded', 'false')
    const otherRepository = join(directory, 'other-repository')
    execFileSync('git', ['init', otherRepository], { stdio: 'pipe' })
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Workspace Test',
        '-c',
        'user.email=workspace@example.invalid',
        'commit',
        '--allow-empty',
        '-m',
        'Initial fixture',
      ],
      { cwd: otherRepository, stdio: 'pipe' },
    )
    const otherRegistration = await invokeRpc(window, 'workspace:registerProject', {
      commandId: randomUUID(),
      path: otherRepository,
      name: 'Another project',
    })
    expect(otherRegistration.ok).toBe(true)
    await expect
      .poll(async () => JSON.stringify(await invokeRpc(window, 'workspace:listProjects', {})))
      .toContain('Another project')
    // The selected chat stays listed in its collapsed section.
    await expect(taskRow).toHaveAttribute('aria-current', 'page')
    await expect(sectionToggle).toHaveAttribute('aria-expanded', 'false')
    await window.getByRole('button', { name: 'New chat', exact: true }).click()
    const newChat = window.getByRole('region', { name: 'New chat', exact: true })
    await expect(newChat.getByRole('combobox', { name: 'Project', exact: true })).toHaveText('No project')
    await newChat.getByRole('textbox', { name: 'Prompt', exact: true }).fill('A draft without a repository')
    await expect(newChat.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
    expect(await invokeRpc(window, 'workspace:listTasks', { projectId: project.id })).toEqual(tasks)
    await window.reload()
    await switchVertical(window, 'Workspace')
    await expect(newChat.getByRole('textbox', { name: 'Prompt', exact: true })).toHaveText(
      'A draft without a repository',
    )
    await window.screenshot({ path: test.info().outputPath('workspace.png'), fullPage: true })
    expect(pageErrors).toEqual([])
    const closeStarted = performance.now()
    await launched.close()
    launched = undefined
    const closeMs = performance.now() - closeStarted
    expect(closeMs).toBeLessThan(15_000)
    // The shell and the server each keep an operational log (ADR 0060); both are read.
    const shutdownRecords = readFileSync(shutdownLog, 'utf8')
      .split('\n')
      .filter(line => line.trim().length > 0)
      .map(line => JSON.parse(line) as Record<string, unknown>)
    expect(shutdownRecords.filter(record => record.event === 'workspace.close')).toEqual([
      expect.objectContaining({ level: 'info', outcome: 'success', code: 'cleanup-confirmed' }),
    ])
    test.info().annotations.push({ type: 'workspace-close-ms', description: closeMs.toFixed(0) })
  } finally {
    await launched?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
