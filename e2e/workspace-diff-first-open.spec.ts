import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'

import { expect, type Page, test } from '@playwright/test'

import { dismissOnboarding, launchApp } from './app'

function removeTestDirectory(directory: string): void {
  const absolute = resolve(directory)
  if (!absolute.startsWith(`${resolve(tmpdir())}${sep}watchtower-diff-first-open-`))
    throw new Error('Unexpected test directory')
  rmSync(absolute, { recursive: true, force: true })
}

function git(repository: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: repository, windowsHide: true, stdio: 'pipe' })
}

function lines(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `export const ${prefix}${index} = { value: "original-${index}" }`)
}

/** A working tree with 140 changed files: small edits, medium and large rewrites, additions and deletions. */
function writeFixture(repository: string): void {
  execFileSync('git', ['init', repository], { windowsHide: true, stdio: 'pipe' })
  const files = [
    ...Array.from({ length: 100 }, (_, index) => ({ path: `src/feature-${index}/module.ts`, size: 120, every: 40 })),
    ...Array.from({ length: 20 }, (_, index) => ({ path: `src/medium/file-${index}.ts`, size: 1500, every: 25 })),
    ...Array.from({ length: 4 }, (_, index) => ({ path: `src/large/file-${index}.ts`, size: 12_000, every: 50 })),
    { path: 'generated/data.ts', size: 20_000, every: 20 },
    ...Array.from({ length: 5 }, (_, index) => ({ path: `old/removed-${index}.ts`, size: 80, every: 0 })),
  ]
  for (const file of files) {
    mkdirSync(dirname(join(repository, file.path)), { recursive: true })
    writeFileSync(join(repository, file.path), lines('item', file.size).join('\n') + '\n')
  }
  git(repository, 'add', '.')
  git(
    repository,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'Fixture',
  )
  for (const file of files) {
    if (file.every === 0) unlinkSync(join(repository, file.path))
    else
      writeFileSync(
        join(repository, file.path),
        lines('item', file.size)
          .map((line, index) => (index % file.every === 0 ? line.replace('original', 'changed') : line))
          .join('\n') + '\n',
      )
  }
  mkdirSync(join(repository, 'added'))
  for (let index = 0; index < 10; index++)
    writeFileSync(join(repository, 'added', `new-${index}.ts`), lines('fresh', 200).join('\n') + '\n')
}

/** Counts React commits through the DevTools global hook; installed before the renderer bundle runs. */
function installCommitCounter(): void {
  const probe = { commits: 0 }
  Object.assign(window, {
    diffProbe: probe,
    __REACT_DEVTOOLS_GLOBAL_HOOK__: {
      supportsFiber: true,
      renderers: new Map(),
      inject: () => 1,
      checkDCE: () => undefined,
      onScheduleFiberRoot: () => undefined,
      onCommitFiberUnmount: () => undefined,
      onPostCommitFiberRoot: () => undefined,
      onCommitFiberRoot: () => {
        probe.commits++
      },
    },
  })
}

async function takeCommits(window: Page): Promise<number> {
  return window.evaluate(() => {
    const probe = (window as unknown as { diffProbe: { commits: number } }).diffProbe
    const commits = probe.commits
    probe.commits = 0
    return commits
  })
}

test('the first open of a Diff with many changed files settles fast, without a render loop, errors or a crash', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'watchtower-diff-first-open-'))
  const repository = join(directory, 'repository')
  let launched: Awaited<ReturnType<typeof launchApp>> | undefined
  try {
    writeFixture(repository)
    launched = await launchApp(directory)
    const { app, window, pageErrors } = launched
    const reactProblems: string[] = []
    window.on('console', message => {
      if (/Maximum update depth|Too many re-renders|Minified React error|MenuGroupContext/.test(message.text()))
        reactProblems.push(message.text().slice(0, 300))
    })
    let crashed = false
    window.on('crash', () => {
      crashed = true
    })
    await app.evaluate(({ BrowserWindow }) => {
      for (const browserWindow of BrowserWindow.getAllWindows())
        browserWindow.webContents.setBackgroundThrottling(false)
    })
    await window.context().addInitScript(installCommitCounter)
    await window.reload()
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
    await panel.getByRole('button', { name: 'Add panel tab', exact: true }).click()

    const opened = Date.now()
    await window.getByRole('menuitem', { name: 'Diff', exact: true }).click()
    const active = panel.getByRole('tabpanel')
    await expect(active.locator('[data-title]').first()).toBeVisible({ timeout: 60_000 })
    const firstHeaderMs = Date.now() - opened
    await takeCommits(window)
    await window.waitForTimeout(5000)
    const settledCommits = await takeCommits(window)

    const expanding = Date.now()
    await active.getByRole('button', { name: 'Expand all files', exact: true }).click()
    await expect(active.locator('[data-line]').first()).toBeVisible({ timeout: 30_000 })
    const firstLineMs = Date.now() - expanding

    const box = await active.locator('diffs-container').first().boundingBox()
    if (box) await window.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 200))
    for (let step = 0; step < 20; step++) {
      await window.mouse.wheel(0, 3000)
      await window.waitForTimeout(250)
    }
    // The window survives the scroll: the diff is still mounted and responsive.
    await expect(active.locator('[data-title]').first()).toBeVisible()
    await test.info().attach('diff-first-open.json', {
      body: JSON.stringify({ firstHeaderMs, settledCommits, firstLineMs }, null, 2),
      contentType: 'application/json',
    })

    expect(crashed).toBe(false)
    expect(pageErrors).toEqual([])
    expect(reactProblems).toEqual([])
    expect(firstHeaderMs).toBeLessThan(20_000)
    expect(firstLineMs).toBeLessThan(10_000)
    // An idle Diff commits a few times a second at most (worker results, timers); a render loop commits thousands.
    expect(settledCommits).toBeLessThan(250)
  } finally {
    await launched?.close()
    removeTestDirectory(directory)
  }
})
