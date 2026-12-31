import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { expect, test } from '@playwright/test'

import { dismissOnboarding, launchApp } from './app'

const CLI = resolve('../cli/dist/watchtower.js')
const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`

function writeScript(file: string, body: string): void {
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
}

async function serve(home: string, env: NodeJS.ProcessEnv): Promise<ChildProcess> {
  const server = spawn(process.execPath, [CLI, 'serve', '--data-dir', join(home, 'data')], { env })
  await new Promise<void>((done, fail) => {
    server.stdout.on('data', chunk => {
      if (String(chunk).includes('is running')) done()
    })
    server.once('exit', code => fail(new Error(`The server exited with code ${code}`)))
  })
  return server
}

async function stop(server: ChildProcess | undefined): Promise<void> {
  if (!server || server.exitCode !== null) return
  const exited = new Promise(done => server.once('exit', done))
  server.kill('SIGTERM')
  await exited
}

test('opens a chat of another machine, survives its server stopping and comes back', async () => {
  test.skip(process.platform === 'win32', 'the stand-in for ssh is a shell script')
  test.setTimeout(240_000)
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: resolve('../server') })
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: resolve('../cli') })
  const directory = mkdtempSync(join(tmpdir(), 'watchtower-machines-'))
  const home = join(directory, 'other-home')
  const agents = join(home, 'bin')
  const local = join(directory, 'bin')
  for (const folder of [agents, local, join(home, '.local', 'bin'), join(home, 'shop')])
    mkdirSync(folder, { recursive: true })
  const env = { ...process.env, HOME: home, PATH: `${agents}:${process.env.PATH ?? ''}` }
  const node = quote(process.execPath)
  writeScript(
    join(agents, 'gemini'),
    `exec ${node} ${quote(resolve('e2e/fixtures/workspace-agent.mjs'))} ${quote(join(home, 'protocol.jsonl'))} "$@"`,
  )
  writeScript(
    join(home, '.local', 'bin', 'watchtower'),
    `WATCHTOWER_DATA_DIR=${quote(join(home, 'data'))} exec ${node} ${quote(CLI)} "$@"`,
  )
  // Runs the command as ssh would on the other machine, and refuses every other name.
  writeScript(
    join(local, 'ssh'),
    `while [ "$1" != "--" ]; do shift; done\n[ "$2" = "workstation" ] || exit 255\nHOME=${quote(home)} exec sh -c "$3"`,
  )

  let server: ChildProcess | undefined
  let launched: Awaited<ReturnType<typeof launchApp>> | undefined
  try {
    server = await serve(home, env)
    // Exits with 3: the agent waits for an approval.
    expect(() =>
      execFileSync(
        process.execPath,
        [CLI, '--data-dir', join(home, 'data'), 'run', 'Inspect it', '--agent', 'gemini', '--dir', join(home, 'shop')],
        { env, stdio: 'pipe' },
      ),
    ).toThrow(expect.objectContaining({ status: 3 }))

    launched = await launchApp(directory, undefined, local)
    const { window } = launched
    await dismissOnboarding(window)
    await window.getByRole('button', { name: 'Settings', exact: true }).click()
    await window.getByRole('button', { name: 'Machines', exact: true }).click()
    for (const host of ['workstation', 'nowhere']) {
      await window.getByLabel('Add a machine').fill(host)
      await window.getByRole('button', { name: 'Add', exact: true }).click()
      await expect(window.getByLabel('Add a machine')).toHaveValue('')
    }
    const settings = window.getByRole('dialog', { name: 'Settings' })
    await expect(settings.getByRole('img', { name: 'Connected' })).toBeVisible({ timeout: 30_000 })
    await expect(settings.getByText('ssh nowhere', { exact: true })).toBeVisible()
    await window.keyboard.press('Escape')

    const other = window.getByRole('region', { name: 'workstation', exact: true })
    await expect(other.getByText('1 waiting')).toBeVisible()
    await other.getByRole('button', { name: /Inspect it/ }).click()
    await expect(window.getByText('Workspace on workstation')).toBeVisible({ timeout: 30_000 })
    await window.getByRole('button', { name: 'Inspect once' }).click()
    await expect(window.getByText('Checkout inspection finished.')).toBeVisible()

    await stop(server)
    await expect(window.getByRole('button', { name: 'Retry', exact: true })).toBeVisible({ timeout: 30_000 })
    server = await serve(home, env)
    await window.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect(window.getByRole('button', { name: 'Retry', exact: true })).toBeHidden({ timeout: 60_000 })
    await expect(window.getByText('Checkout inspection finished.')).toBeVisible()

    // With the other machine gone and nothing loaded, the way back must still work.
    await stop(server)
    await window.reload()
    await expect(window.getByRole('status')).not.toContainText('reconnecting', { timeout: 30_000 })
    await window.getByRole('status').getByRole('button', { name: 'Back to this computer' }).click({ timeout: 30_000 })
    await expect(window.getByText('What should we work on?')).toBeVisible({ timeout: 30_000 })
    await expect(window.getByText('Workspace', { exact: true })).toBeVisible()
    expect(launched.pageErrors).toEqual([])
  } finally {
    await launched?.close()
    await stop(server)
    rmSync(directory, { recursive: true, force: true })
  }
})
