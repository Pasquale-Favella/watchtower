const assert = require('node:assert/strict')
const { execFileSync, spawnSync } = require('node:child_process')
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { homedir, tmpdir } = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')

// Runs the Windows service and reaches it over a real SSH connection. Needs an SSH server on this machine that knows
// the current user as `workstation`, administrator rights to change its shell, and built server and command bundles.
const HOST = 'workstation'
const ROOT = path.resolve(__dirname, '..')
const CLI = path.join(ROOT, 'apps', 'cli', 'dist', 'watchtower.js')
// Paths that cmd, the task and the launcher must each read as written.
const directory = path.join(tmpdir(), 'Società & 100% (test)')
const dataDir = path.join(directory, 'data')
const LAUNCHER = path.join(homedir(), '.local', 'bin', 'watchtower.cmd')
const SHELLS = [
  String.raw`C:\Windows\System32\cmd.exe`,
  String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,
  String.raw`C:\Program Files\PowerShell\7\pwsh.exe`,
]
const MESSAGE = `it's "quoted" & %PATH% ^ | $HOME è\nsecond line\\`

function watchtower(args, expected = 0, input = '') {
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', input })
  assert.equal(status, expected, `${args.join(' ')}\n${stdout}\n${stderr}`)
  console.log(`PASS ${JSON.stringify(args)} exits with ${status}`)
  return stdout
}
const remote = (...args) => watchtower(['--on', HOST, ...args])
const service = action => watchtower(['service', action, '--data-dir', dataDir])
const json = text =>
  text
    .trim()
    .split('\n')
    .map(line => JSON.parse(line))
const serverPid = () => JSON.parse(readFileSync(path.join(dataDir, 'server.json'), 'utf8')).pid

async function until(what, check) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      if (check()) return console.log(`PASS ${what}`)
    } catch {
      // Not there yet.
    }
    await wait(1_000)
  }
  throw new Error(`Timed out: ${what}`)
}
const isAlive = pid => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

async function main() {
  if (process.platform !== 'win32') throw new Error('This check must run on Windows')
  mkdirSync(path.join(directory, 'shop'), { recursive: true })
  execFileSync('git', ['init', '--quiet', path.join(directory, 'shop')])
  watchtower(['--on', HOST, 'status'], 1)
  // The task gets the user's own PATH, not the one of this process.
  const agent = path.join(ROOT, 'apps', 'desktop', 'e2e', 'fixtures', 'workspace-agent.mjs')
  const agents = path.join(homedir(), 'watchtower-ci-agents')
  mkdirSync(agents, { recursive: true })
  writeFileSync(
    path.join(agents, 'gemini.cmd'),
    `@echo off\r\n"${process.execPath}" "${agent}" "${path.join(agents, 'protocol.jsonl')}" %*\r\n`,
  )
  execFileSync('powershell', [
    '-NoProfile',
    '-Command',
    `[Environment]::SetEnvironmentVariable('Path', '${agents};' + [Environment]::GetEnvironmentVariable('Path', 'User'), 'User')`,
  ])
  service('install')
  try {
    assert.match(service('status'), /is running/)
    for (const [index, shell] of SHELLS.entries()) {
      console.log(`SSH shell: ${shell}`)
      execFileSync('reg', ['add', String.raw`HKLM\SOFTWARE\OpenSSH`, '/v', 'DefaultShell', '/d', shell, '/f'])
      const project = path.join(directory, 'shop')
      const [started] = json(
        watchtower(['--on', HOST, 'run', MESSAGE, '--stdin', '--agent', 'gemini', '--dir', project, '--json'], 3, 'è'),
      )
      const waiting = json(remote('chats', '--json'))
      assert.equal(waiting.length, index + 1)
      assert.equal(waiting[0].id, started.chat)
      assert.equal(waiting[0].needsYou, true)
      assert.match(remote('approve', started.chat), /^Allowed/)
    }
    const prompts = readFileSync(path.join(agents, 'protocol.jsonl'), 'utf8')
    assert.equal(prompts.split(JSON.stringify(`${MESSAGE}\n\nè`).slice(1, -1)).length - 1, SHELLS.length)
    console.log('PASS the agent read every message as typed')

    const crashed = serverPid()
    process.kill(crashed)
    await until('a crashed server starts again', () => serverPid() !== crashed && isAlive(serverPid()))
    const replaced = serverPid()
    service('install')
    assert.notEqual(serverPid(), replaced)
    assert.equal(json(remote('status', '--json'))[0].chats, SHELLS.length)
  } finally {
    const last = serverPid()
    service('uninstall')
    await until('the server stops with its service', () => !isAlive(last))
  }
  assert.throws(() => readFileSync(LAUNCHER))
  assert.match(service('status'), /not installed/)
  rmSync(directory, { recursive: true, force: true })
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
