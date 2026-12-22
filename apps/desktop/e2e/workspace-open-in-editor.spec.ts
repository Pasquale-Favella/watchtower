import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'

import { expect, test } from '@playwright/test'

import { dismissOnboarding, launchApp } from './app'

const PREFIX = 'watchtower-open-in-editor-'

function removeTestDirectory(directory: string): void {
  const absolute = resolve(directory)
  if (!absolute.startsWith(`${resolve(tmpdir())}${sep}${PREFIX}`)) throw new Error('Unexpected test directory')
  rmSync(absolute, { recursive: true, force: true })
}

/** Runs in the server process before the server itself loads. */
const EDITOR_LAUNCH_HOOK = `
const childProcess = require('node:child_process')
const { appendFileSync } = require('node:fs')
const log = process.env.WATCHTOWER_E2E_EDITOR_LAUNCHES
const original = childProcess.spawn
const stand = process.platform === 'win32' ? (process.env.SystemRoot || 'C:\\\\Windows') + '\\\\System32\\\\hostname.exe' : 'true'
const isFakeEditor = command => /(?:[\\\\/]Code\\.exe|[\\\\/]fake-bin[\\\\/]code)$/i.test(String(command))
childProcess.spawn = function (command, args, options) {
  if (!log || !isFakeEditor(command)) return original.apply(this, arguments)
  appendFileSync(log, JSON.stringify({ command, args: [...(args || [])] }) + '\\n')
  return original(stand, [], options)
}
`

interface Launch {
  readonly command: string
  readonly args: readonly string[]
}

/** Windows program roots the app sees; they point at an empty folder so no installed editor is detected. */
const PROGRAM_ROOTS = ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)'] as const

test('the file view opens the file in a detected editor through its pill and menus', async () => {
  const directory = mkdtempSync(join(tmpdir(), PREFIX))
  const repository = join(directory, 'repository')
  const programs = join(directory, 'programs')
  const fakeBin = join(directory, 'fake-bin')
  const savedRoots = Object.fromEntries(PROGRAM_ROOTS.map(name => [name, process.env[name]]))
  let launched: Awaited<ReturnType<typeof launchApp>> | undefined
  try {
    mkdirSync(programs)
    mkdirSync(fakeBin)
    mkdirSync(join(repository, 'src'), { recursive: true })
    execFileSync('git', ['init', repository], { windowsHide: true, stdio: 'pipe' })
    writeFileSync(join(repository, 'src', 'example.ts'), 'export const value = 1\n')
    // A stand-in VS Code: an empty file where detection looks. It is never executed: the spawn below is intercepted.
    if (process.platform !== 'win32') {
      writeFileSync(join(fakeBin, 'code'), '#!/bin/sh\nexit 0\n')
      chmodSync(join(fakeBin, 'code'), 0o755)
    }
    for (const name of PROGRAM_ROOTS) process.env[name] = programs
    // The server process launches editors (ADR 0060). The shell starts it from a wrapper entry that records each
    // editor launch in a file and starts a harmless system command in its place, then loads the built server.
    const launchLog = join(directory, 'editor-launches.jsonl')
    const serverEntry = join(directory, 'server-entry.cjs')
    writeFileSync(
      serverEntry,
      `${EDITOR_LAUNCH_HOOK}\nrequire(${JSON.stringify(join(__dirname, '..', 'out', 'server', 'bin.js'))})\n`,
    )
    launched = await launchApp(
      directory,
      async profile => {
        if (process.platform !== 'win32') return
        const install = join(profile, 'isolated-localappdata', 'Programs', 'Microsoft VS Code')
        mkdirSync(install, { recursive: true })
        writeFileSync(join(install, 'Code.exe'), '')
      },
      process.platform === 'win32' ? undefined : fakeBin,
      { WATCHTOWER_SERVER_ENTRY: serverEntry, WATCHTOWER_E2E_EDITOR_LAUNCHES: launchLog },
    )
    const { app, window, pageErrors } = launched
    const launches = (): Launch[] =>
      existsSync(launchLog)
        ? readFileSync(launchLog, 'utf8')
            .split('\n')
            .filter(line => line.length > 0)
            .map(line => JSON.parse(line) as Launch)
        : []

    await dismissOnboarding(window)
    await window.getByRole('combobox', { name: 'Project', exact: true }).click()
    await window.getByRole('option', { name: /^Add project/ }).click()
    const dialog = window.getByRole('dialog', { name: 'Add project', exact: true })
    await dialog.getByRole('option', { name: /^Local folder/ }).click()
    await dialog.getByRole('combobox', { name: 'Project folder', exact: true }).fill(repository)
    await dialog.getByRole('button', { name: /^Add \(/ }).click()
    await window
      .locator('header[aria-label="Chat header"]')
      .getByRole('button', { name: 'Right panel', exact: true })
      .click()
    const panel = window.getByRole('complementary', { name: 'Right panel', exact: true })
    await panel.getByRole('button', { name: 'Files', exact: true }).click()
    let active = panel.getByRole('tabpanel')
    await active.getByRole('button', { name: 'Expand all folders', exact: true }).click()
    await active.locator('button[data-item-path="src/example.ts"]').click()
    active = panel.getByRole('tabpanel')
    await expect(active.locator('[data-line]').filter({ hasText: 'export const value = 1' })).toBeVisible()

    const pill = active.getByRole('group', { name: 'Open in editor', exact: true })
    const primary = pill.getByRole('button', { name: 'Open in VS Code', exact: true })
    await expect(primary).toBeEnabled()
    await expect(primary).toHaveText('VS Code')
    await primary.click()
    await expect.poll(() => launches().length).toBe(1)
    const [first] = launches()
    expect(first?.args).toEqual([join(await realRepository(app, repository), 'src', 'example.ts')])

    await pill.getByRole('button', { name: 'Choose editor', exact: true }).click()
    const editorMenu = window.getByRole('menu', { name: 'Choose editor', exact: true })
    await expect(editorMenu.getByRole('group').first()).toContainText('Open in')
    await expect(editorMenu.getByRole('menuitem', { name: /VS Code/ })).toBeVisible()
    await expect(editorMenu.getByRole('menuitem', { name: /Default app/ })).toBeVisible()
    await expect(editorMenu.getByRole('menuitem', { name: 'Refresh editors' })).toBeVisible()
    await expect(editorMenu.getByRole('menuitem', { name: /^Reveal in / })).toBeVisible()
    await window.screenshot({ path: test.info().outputPath('open-in-editor-menu.png') })
    await editorMenu.getByRole('menuitem', { name: 'Copy path', exact: true }).click()
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('src/example.ts')
    await expect(editorMenu).toBeHidden()

    await active.getByRole('button', { name: 'File actions', exact: true }).click()
    const actions = window.getByRole('menu', { name: 'File actions', exact: true })
    for (const name of [
      /^Open in VS Code$/,
      /^Open with$/,
      /^Reveal in /,
      /^Add to chat$/,
      /^Copy file path$/,
      /^Download file$/,
    ])
      await expect(actions.getByRole('menuitem', { name })).toBeVisible()
    await window.screenshot({ path: test.info().outputPath('file-actions-menu.png') })
    await actions.getByRole('menuitem', { name: /^Open in VS Code$/ }).click()
    await expect.poll(() => launches().length).toBe(2)
    expect(pageErrors).toEqual([])
  } finally {
    for (const name of PROGRAM_ROOTS) {
      const saved = savedRoots[name]
      if (saved === undefined) Reflect.deleteProperty(process.env, name)
      else process.env[name] = saved
    }
    await launched?.close()
    removeTestDirectory(directory)
  }
})

/** The checkout path as main resolves it (a temp folder can sit behind a symlink or a short name). */
async function realRepository(app: Awaited<ReturnType<typeof launchApp>>['app'], repository: string): Promise<string> {
  return app.evaluate((_, path) => {
    const main = Reflect.get(globalThis, 'process') as NodeJS.Process & { mainModule?: NodeJS.Module }
    const fs = main.mainModule?.require('node:fs') as typeof import('node:fs')
    return fs.realpathSync.native(path)
  }, repository)
}
