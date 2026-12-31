import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, resolve, sep } from 'node:path'

import { expect, test } from '@playwright/test'

import { dismissOnboarding, launchApp } from './app'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe', windowsHide: true })
    .toString()
    .trim()

/** Serves a Git directory over HTTP, holding every request until `release`. */
async function serveHeldRemote(gitDirectory: string) {
  let release = () => {}
  const released = new Promise<void>(done => (release = done))
  const server = createServer((request, response) => {
    void released.then(() => {
      const file = join(
        gitDirectory,
        new URL(request.url ?? '/', 'http://localhost').pathname.replace(/^\/late\.git/, ''),
      )
      if (existsSync(file)) response.end(readFileSync(file))
      else response.writeHead(404).end()
    })
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/late.git`,
    release,
    close: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}

test('add project registers folders without Git, creates new repositories and clones without GitHub', async () => {
  const directory = mkdtempSync(join(resolve('.'), '.watchtower-setup-'))
  const remote = join(directory, 'remotes', 'origin-repo')
  let launched: Awaited<ReturnType<typeof launchApp>> | undefined
  try {
    mkdirSync(remote, { recursive: true })
    git(remote, 'init', '--quiet')
    git(
      remote,
      '-c',
      'user.name=Setup Test',
      '-c',
      'user.email=setup@example.invalid',
      'commit',
      '--allow-empty',
      '-qm',
      'Remote fixture',
    )
    launched = await launchApp(directory)
    const { window } = launched
    await dismissOnboarding(window)
    const picker = window.getByRole('combobox', { name: 'Project', exact: true })
    const addProject = window.getByRole('dialog', { name: 'Add project' })
    const openAddProject = async () => {
      await picker.click()
      await window.getByRole('option', { name: /^Add project/ }).click()
      await expect(addProject).toBeVisible()
    }

    await openAddProject()
    await addProject.getByRole('option', { name: /^Local folder/ }).click()
    const folder = addProject.getByRole('combobox', { name: 'Project folder', exact: true })
    await folder.fill(join(directory, 'made-here'))
    const createAndAdd = addProject.getByRole('button', { name: 'Create & Add (Enter)', exact: true })
    await expect(createAndAdd).toBeEnabled()
    await folder.press('Enter')
    await expect(addProject).toHaveCount(0)
    await expect(picker).toHaveText('made-here')
    expect(existsSync(join(directory, 'made-here'))).toBe(true)
    expect(existsSync(join(directory, 'made-here', '.git'))).toBe(false)

    mkdirSync(join(directory, 'plain-folder'))
    await openAddProject()
    await addProject.getByRole('option', { name: /^Local folder/ }).click()
    await folder.fill(join(directory, 'plain-folder'))
    await expect(addProject.getByRole('button', { name: 'Add (Enter)', exact: true })).toBeEnabled()
    await folder.press('Enter')
    await expect(addProject).toHaveCount(0)
    await expect(picker).toHaveText('plain-folder')
    expect(existsSync(join(directory, 'plain-folder', '.git'))).toBe(false)

    await openAddProject()
    await addProject.getByRole('option', { name: /^Local folder/ }).click()
    await folder.fill(`${directory}${sep}`)
    await expect(addProject.getByRole('option', { name: 'made-here', exact: true })).toBeVisible()
    await addProject.getByRole('button', { name: 'Back', exact: true }).click()
    await addProject.getByRole('option', { name: /^New project/ }).click()
    const name = addProject.getByRole('combobox', { name: 'Project name', exact: true })
    await name.fill('fresh-app')
    await expect(addProject.getByText(`Creates ${join(directory, 'fresh-app')}`, { exact: true })).toBeVisible()
    await name.press('Enter')
    await expect(addProject).toHaveCount(0)
    await expect(picker).toHaveText('fresh-app')
    expect(git(join(directory, 'fresh-app'), 'rev-parse', '--is-inside-work-tree')).toBe('true')

    await openAddProject()
    await addProject.getByRole('option', { name: /^Clone from Git URL/ }).click()
    const url = addProject.getByRole('combobox', { name: 'Git URL', exact: true })
    await url.fill(remote)
    await url.press('Enter')
    const destination = addProject.getByRole('combobox', { name: 'Project folder', exact: true })
    await expect(destination).toHaveValue(`~/origin-repo`)
    await destination.fill(join(directory, 'origin-repo'))
    await expect(addProject.getByRole('button', { name: 'Clone (Enter)', exact: true })).toBeEnabled()
    await destination.press('Enter')
    await expect(addProject).toHaveCount(0)
    await expect(picker).toHaveText('origin-repo')
    expect(git(join(directory, 'origin-repo'), 'log', '--format=%s')).toBe('Remote fixture')

    await openAddProject()
    await addProject.getByRole('option', { name: /^Clone from Git URL/ }).click()
    await url.fill(remote)
    await url.press('Enter')
    // made-here is an empty folder, which clone accepts; a non-empty destination is needed.
    await destination.fill(join(directory, 'fresh-app'))
    await expect(addProject.getByRole('button', { name: 'Clone (Enter)', exact: true })).toBeEnabled()
    await destination.press('Enter')
    await expect(addProject.getByRole('alert')).toHaveText('The destination folder is not empty.')
    expect(launched.pageErrors).toEqual([])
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

test('add project keeps the keyboard in the dialog from the picker to the new Project', async () => {
  const directory = mkdtempSync(join(resolve('.'), '.watchtower-setup-'))
  let launched: Awaited<ReturnType<typeof launchApp>> | undefined
  let closeRemote: (() => void) | undefined
  try {
    mkdirSync(join(directory, 'taken', 'content'), { recursive: true })
    mkdirSync(join(directory, 'remote'))
    git(join(directory, 'remote'), 'init', '--quiet')
    git(
      join(directory, 'remote'),
      '-c',
      'user.name=Setup Test',
      '-c',
      'user.email=setup@example.invalid',
      'commit',
      '--allow-empty',
      '-qm',
      'Remote fixture',
    )
    git(join(directory, 'remote'), 'update-server-info')
    const remote = await serveHeldRemote(join(directory, 'remote', '.git'))
    closeRemote = remote.close
    launched = await launchApp(directory)
    const { app, window } = launched
    await dismissOnboarding(window)
    const { keyboard } = window
    const picker = window.getByRole('combobox', { name: 'Project', exact: true })
    const addProject = window.getByRole('dialog', { name: 'Add project' })
    const sources = addProject.getByRole('combobox', { name: 'Add project', exact: true })
    const folder = addProject.getByRole('combobox', { name: 'Project folder', exact: true })
    const openFromPicker = async () => {
      await picker.press('Enter')
      await expect(window.getByRole('combobox', { name: 'Search Projects' })).toBeFocused()
      await keyboard.type('add')
      await keyboard.press('Enter')
      await expect(sources).toBeFocused()
    }
    const replaceText = async (text: string) => {
      await keyboard.press('ControlOrMeta+a')
      await keyboard.insertText(text)
    }

    await openFromPicker()

    await keyboard.type('git url')
    await keyboard.press('Enter')
    const url = addProject.getByRole('combobox', { name: 'Git URL', exact: true })
    await expect(url).toBeFocused()
    await keyboard.press('Backspace')
    await expect(sources).toBeFocused()
    await keyboard.type('git url')
    await keyboard.press('Enter')
    await expect(url).toBeFocused()
    await keyboard.insertText(join(directory, 'remote'))
    await keyboard.press('Enter')
    await expect(folder).toBeFocused()
    await replaceText(join(directory, 'taken'))
    await expect(addProject.getByRole('button', { name: 'Clone (Enter)', exact: true })).toBeEnabled()
    await keyboard.press('Enter')
    await expect(addProject.getByRole('alert')).toHaveText('The destination folder is not empty.')
    await expect(folder).toBeFocused()

    await addProject.getByRole('button', { name: 'Back', exact: true }).press('Enter')
    await expect(url).toBeFocused()
    await keyboard.press('Backspace')
    await expect(sources).toBeFocused()

    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: true, filePaths: [] })
    })
    const fileManager = addProject.getByRole('button', { name: /^Open in / })
    await fileManager.press('Enter')
    await expect(fileManager).toBeEnabled()
    await expect(fileManager).toBeFocused()
    await keyboard.press('Shift+Tab')
    await expect(sources).toBeFocused()

    // A held Enter opens the folder step and stops there.
    await keyboard.press('ArrowDown')
    await keyboard.down('Enter')
    await expect(folder).toBeFocused()
    await expect(addProject.getByRole('button', { name: 'Add (Enter)', exact: true })).toBeEnabled()
    await keyboard.down('Enter')
    await keyboard.up('Enter')
    await expect(folder).toBeEditable()
    await expect(folder).toHaveValue('~/')

    await replaceText(join(directory, 'roadmap'))
    await expect(addProject.getByRole('button', { name: 'Create & Add (Enter)', exact: true })).toBeEnabled()
    await keyboard.press('Enter')
    await expect(addProject).toHaveCount(0)
    await expect(picker).toHaveText('roadmap')
    const prompt = window.getByRole('textbox', { name: 'Prompt', exact: true })
    await expect(prompt).toBeFocused()
    await keyboard.type('draft')
    await keyboard.down('Enter')
    await keyboard.down('Enter')
    await keyboard.up('Enter')
    await expect(prompt.locator('p')).toHaveText(['draft'])

    await picker.press('Enter')
    await expect(window.getByRole('combobox', { name: 'Search Projects' })).toBeFocused()
    await keyboard.type('ad')
    await expect(window.getByRole('option')).toHaveText([/^roadmap/, /^Add project/])
    await keyboard.press('ArrowDown')
    await keyboard.press('Enter')
    await expect(sources).toBeFocused()

    // A clone that finishes after its dialog was dismissed must not redirect the next cancel.
    await keyboard.type('git url')
    await keyboard.press('Enter')
    await expect(url).toBeFocused()
    await keyboard.insertText(remote.url)
    await keyboard.press('Enter')
    await expect(folder).toBeFocused()
    await replaceText(join(directory, 'late'))
    await expect(addProject.getByRole('button', { name: 'Clone (Enter)', exact: true })).toBeEnabled()
    await keyboard.press('Enter')
    await expect(folder).not.toBeEditable()
    await expect(folder).toBeFocused()
    await keyboard.press('Escape')
    await expect(addProject).toHaveCount(0)
    remote.release()
    await expect(picker).toHaveText('late')
    await openFromPicker()
    await keyboard.press('Escape')
    await expect(addProject).toHaveCount(0)
    await expect(picker).toBeFocused()
    expect(launched.pageErrors).toEqual([])
  } finally {
    await launched?.close()
    closeRemote?.()
    rmSync(directory, { recursive: true, force: true })
  }
})
