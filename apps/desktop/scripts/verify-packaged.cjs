const assert = require('node:assert/strict')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const os = require('node:os')
const path = require('node:path')
const { prepareProviderFixture } = require('./fixtures/provider.cjs')
const { createRequire } = require('node:module')
const fromRepo = createRequire(path.join(process.cwd(), 'package.json'))
const { _electron: electron, expect } = fromRepo('@playwright/test')
const { Client } = fromRepo('@modelcontextprotocol/sdk/client/index.js')
const { StreamableHTTPClientTransport } = fromRepo('@modelcontextprotocol/sdk/client/streamableHttp.js')
const { StdioClientTransport, getDefaultEnvironment } = fromRepo('@modelcontextprotocol/sdk/client/stdio.js')

function parseOptions(args) {
  const options = { executablePath: null, help: false }
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--help' || arg === '-h') {
      options.help = true
    } else if (arg === '--executable') {
      options.executablePath = args[++index]
      if (!options.executablePath) throw new Error('--executable requires a path')
    } else if (arg.startsWith('--executable=')) {
      options.executablePath = arg.slice('--executable='.length)
      if (!options.executablePath) throw new Error('--executable requires a path')
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  return options
}

function defaultExecutablePath(platform) {
  const layouts = {
    win32: path.join('dist', 'win-unpacked', 'Watchtower.exe'),
    darwin: path.join('dist', 'mac-universal', 'Watchtower.app', 'Contents', 'MacOS', 'Watchtower'),
    linux: path.join('dist', 'linux-unpacked', 'watchtower-desktop'),
  }
  const layout = layouts[platform]
  if (!layout) throw new Error(`Unsupported packaged verification platform: ${platform}`)
  return path.resolve(layout)
}

function resolveExecutablePath(options) {
  const executablePath = path.resolve(options.executablePath ?? defaultExecutablePath(process.platform))
  assert.ok(fs.existsSync(executablePath), `Packaged executable does not exist: ${executablePath}`)
  return executablePath
}

function ledgerMcpProxyEntry(resourcesPath) {
  const archive = path.join(resourcesPath, 'app.asar')
  assert.ok(fs.statSync(archive).isFile(), `Packaged ASAR archive does not exist: ${archive}`)
  return path.join(archive, 'out', 'server', 'ledger-mcp-proxy.js')
}

async function checkMcp(executablePath, entryPath, url, token) {
  const transport = new StdioClientTransport({
    command: executablePath,
    args: [entryPath],
    env: {
      ...getDefaultEnvironment(),
      ELECTRON_RUN_AS_NODE: '1',
      WATCHTOWER_LEDGER_MCP_URL: url,
      WATCHTOWER_LEDGER_MCP_TOKEN: token,
    },
    stderr: 'pipe',
  })
  const client = new Client({ name: 'watchtower-packaged-gate', version: '1.0.0' })
  try {
    await client.connect(transport)
    assert.equal(client.getServerVersion()?.name, 'watchtower-ledger')
    const tools = await client.listTools()
    assert.deepEqual(tools.tools.map(tool => tool.name).sort(), [
      'ledger_calls',
      'ledger_models',
      'ledger_overview',
      'ledger_scope',
      'ledger_sessions',
      'ledger_skills',
    ])
    for (const tool of tools.tools) {
      assert.equal(tool.inputSchema.type, 'object')
      const result = await client.callTool({ name: tool.name })
      assert.notEqual(result.isError, true)
      assert.equal(result.content[0].type, 'text')
      JSON.parse(result.content[0].text)
    }
    assert.equal(
      (await client.callTool({ name: 'ledger_scope', arguments: { scope: { period: 'invalid' } } })).isError,
      true,
    )
    assert.equal((await client.callTool({ name: 'unknown' })).isError, true)
    const resources = await client.listResources()
    assert.equal(resources.resources.length, 3)
    const scopeResource = await client.readResource({ uri: 'ledger://scope' })
    assert.equal(scopeResource.contents[0].mimeType, 'text/markdown')
    assert.ok(scopeResource.contents[0].text.startsWith('# Watchtower data window'))
    const overviewResource = await client.readResource({ uri: 'ledger://overview' })
    assert.equal(overviewResource.contents[0].mimeType, 'application/json')
    JSON.parse(overviewResource.contents[0].text)
    const schemaResource = await client.readResource({ uri: 'ledger://schema' })
    assert.equal(schemaResource.contents[0].mimeType, 'text/markdown')
    assert.ok(schemaResource.contents[0].text.startsWith('# Watchtower ledger schema'))
    const prompts = await client.listPrompts()
    assert.equal(prompts.prompts.length, 1)
    assert.ok((await client.getPrompt({ name: prompts.prompts[0].name })).messages.length > 0)
    console.log(
      'Packaged MCP stdio proxy passed: six tools, generated metadata, invalid/unknown tool results, resources and prompt.',
    )
  } finally {
    try {
      await client.close()
    } finally {
      await transport.close()
      assert.equal(transport.pid, null)
    }
  }
}

async function checkMcpHttp(url, headers) {
  const client = new Client({ name: 'watchtower-packaged-http-gate', version: '1.0.0' })
  try {
    assert.equal(
      (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status,
      401,
    )
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }))
    assert.equal(client.getServerVersion()?.name, 'watchtower-ledger')
    const { tools } = await client.listTools()
    assert.equal(tools.length, 6)
    assert.ok(tools.some(tool => tool.name === 'ledger_scope'))
    for (const name of [
      'ledger_scope',
      'ledger_overview',
      'ledger_sessions',
      'ledger_models',
      'ledger_skills',
      'ledger_calls',
    ]) {
      const result = await client.callTool({ name })
      assert.notEqual(result.isError, true)
      JSON.parse(result.content[0].text)
    }
    assert.equal((await client.listResources()).resources.length, 3)
    for (const uri of ['ledger://scope', 'ledger://overview', 'ledger://schema']) {
      assert.equal((await client.readResource({ uri })).contents.length, 1)
    }
    assert.ok((await client.getPrompt({ name: 'coach-orient' })).messages.length > 0)
    const before = JSON.parse((await client.callTool({ name: 'ledger_scope' })).content[0].text)
    const after = JSON.parse((await client.callTool({ name: 'ledger_scope' })).content[0].text)
    assert.ok(before.calls > 0 && before.sessions > 0, 'Packaged MCP did not read the scanned fixture')
    assert.equal(after.calls, before.calls)
    assert.equal(after.sessions, before.sessions)
    console.log(
      'Packaged MCP HTTP passed: six tools, three resources, prompt, bearer rejection and repeated reads of the scanned ledger.',
    )
  } finally {
    await client.close()
  }
}
async function installRendererRpcProbe(window) {
  await window.evaluate(async () => {
    const bridge = window.api.rpcV1
    const connection = await bridge.connect()
    if (connection._tag !== 'Connected') throw new Error('Packaged RPC connection failed')
    let sequence = 0
    let disposed = false
    const prefix = `watchtower-packaged-${Date.now()}-${Math.random().toString(36).slice(2)}`
    // One read per layer that a request crosses, so a timeout names the one that stopped answering.
    const layers = {
      shell: 'updates:status',
      server: 'app:version',
      'ledger worker': 'settings:info',
      'ledger SQL': 'cadence:get',
    }
    const describeStall = async () => {
      const answers = await Promise.all(
        Object.entries(layers).map(([layer, tag]) =>
          call(tag, null, 10000, false, false).then(
            () => `${layer}: answered`,
            error => `${layer}: ${error.message}`,
          ),
        ),
      )
      return answers.join('; ')
    }
    const call = (tag, payload = null, timeoutMs = 10000, stream = false, diagnose = true) =>
      new Promise((resolve, reject) => {
        if (disposed) return reject(new Error('Packaged RPC probe is disposed'))
        const id = `${prefix}-${++sequence}`
        const started = performance.now()
        let settled = false
        let late
        let unsubscribe = () => {}
        let unsubscribeClose = () => {}
        const finish = (error, value) => {
          if (settled) return
          // The call already failed: only record what became of it while the layers are probed.
          if (late) {
            late.outcome ??= error ? error.message : `replied after ${Math.round(performance.now() - started)}ms`
            return
          }
          settled = true
          clearTimeout(timeout)
          if (stream)
            void bridge
              .send(JSON.stringify({ _tag: 'Interrupt', requestId: id }), connection.generation)
              .catch(() => {})
          unsubscribe()
          unsubscribeClose()
          if (error) reject(error)
          else resolve(value)
        }
        const timeout = setTimeout(async () => {
          const message = `Packaged RPC timed out after ${timeoutMs}ms: ${tag}`
          if (!diagnose) return finish(new Error(message))
          late = {}
          const layerAnswers = await describeStall()
          const outcome = late.outcome ?? 'no reply since'
          late = undefined
          finish(new Error(`${message} (${tag}: ${outcome}; ${layerAnswers})`))
        }, timeoutMs)
        unsubscribe = bridge.onMessage(raw => {
          let frame
          try {
            if (typeof raw !== 'string') throw new Error('Invalid RPC frame')
            frame = JSON.parse(raw)
          } catch {
            return finish(new Error('Malformed packaged RPC response'))
          }
          if (!frame || frame.requestId !== id) return
          if (stream && frame._tag === 'Chunk' && Array.isArray(frame.values) && frame.values.length) {
            void bridge.send(JSON.stringify({ _tag: 'Ack', requestId: id }), connection.generation).catch(() => {})
            return finish(undefined, frame.values[0])
          }
          if (frame._tag === 'Defect') return finish(new Error('Packaged RPC server failure'))
          if (frame._tag !== 'Exit' || !frame.exit || typeof frame.exit !== 'object')
            return finish(new Error('Malformed packaged RPC response'))
          if (frame.exit._tag === 'Success') {
            if (!Object.prototype.hasOwnProperty.call(frame.exit, 'value'))
              return finish(new Error('Malformed packaged RPC success'))
            return finish(undefined, frame.exit.value)
          }
          if (frame.exit._tag !== 'Failure' || !Array.isArray(frame.exit.cause) || frame.exit.cause.length === 0)
            return finish(new Error('Malformed packaged RPC failure'))
          const failure = frame.exit.cause.find(item => item && item._tag === 'Fail' && item.error)
          if (!failure)
            return finish(
              new Error(`Packaged RPC ${tag} failed: ${frame.exit.cause.map(item => item && item._tag).join(', ')}`),
            )
          if (
            typeof failure.error !== 'object' ||
            typeof failure.error._tag !== 'string' ||
            typeof failure.error.code !== 'string' ||
            typeof failure.error.message !== 'string'
          )
            return finish(new Error('Malformed packaged RPC error'))
          const error = new Error(
            `Packaged RPC ${tag} failed: ${failure.error._tag} ${failure.error.code}: ${failure.error.message}`,
          )
          error.rpcError = failure.error
          finish(error)
        }, connection.generation)
        // The bridge drops a closed connection's listeners, so without this a lost connection looks like a slow reply.
        unsubscribeClose = bridge.onClose(
          () => finish(new Error(`Packaged RPC connection closed during ${tag}`)),
          connection.generation,
        )
        bridge
          .send(JSON.stringify({ _tag: 'Request', id, tag, payload, headers: [] }), connection.generation)
          .catch(() => finish(new Error(`Packaged RPC send failed: ${tag}`)))
      })
    window.rpcProbe = {
      call,
      streamFirst: (tag, payload) => call(tag, payload, 10000, true),
      dispose: () => {
        if (disposed) return
        disposed = true
        bridge.disconnect(connection.generation)
      },
    }
  })
}

async function checkRendererRpc(window) {
  const result = await window.evaluate(async () => {
    const status = await window.rpcProbe.call('store:status')
    const name = 'watchtower-packaged-rpc-model'
    const receipt = await window.rpcProbe.call('models:setPrice', {
      model: name,
      inputPricePerMillion: 0,
      outputPricePerMillion: 2,
    })
    const prices = await window.rpcProbe.call('models:getPriceOverrides')
    await window.rpcProbe.call('models:removePriceOverride', { model: name })
    return { status, receipt, price: prices.find(price => price.model === name) }
  })
  assert.equal(result.status.scanned, true)
  assert.equal(result.receipt.ok, true)
  assert.ok(Number.isInteger(result.receipt.configRevision))
  assert.deepEqual(result.price, {
    model: 'watchtower-packaged-rpc-model',
    inputPricePerMillion: 0,
    outputPricePerMillion: 2,
  })
  console.log('Packaged sandbox RPC query and admitted configuration write passed over MessagePort.')
}

// Metadata only: never start a native agent Run.
function isolatedLaunchEnvironment(env) {
  if (process.platform !== 'win32') return env
  const isolated = Object.fromEntries(Object.entries(env).filter(([key]) => key.toLowerCase() !== 'path'))
  const systemDirectory = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
  const git = execFileSync(path.join(systemDirectory, 'where.exe'), ['git.exe'], {
    encoding: 'utf8',
    windowsHide: true,
  })
    .trim()
    .split(/\r?\n/)[0]
  isolated.PATH = [systemDirectory, path.dirname(process.execPath), path.dirname(git)].join(path.delimiter)
  return isolated
}

/** A stalled launch leaves nothing to inspect afterwards, so read the process while it runs. */
function reportStalledMacLaunch(executablePath, profile) {
  const read = (command, args) => {
    try {
      return execFileSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 30_000 })
    } catch (error) {
      return `${command} failed: ${error.message}`
    }
  }
  const processes = read('ps', ['-axo', 'pid,ppid,stat,etime,command'])
    .split('\n')
    .filter(line => line.includes(path.basename(executablePath)) || line.includes('Helper'))
  console.error(`Stalled launch processes:\n${processes.join('\n')}`)
  const pid = read('pgrep', ['-n', '-f', executablePath]).trim().split('\n')[0]
  if (/^\d+$/.test(pid)) {
    console.error(`Main process sample:\n${read('sample', [pid, '2']).slice(0, 12_000)}`)
    void reportMainScriptStack(read('lsof', ['-a', '-p', pid, '-iTCP', '-sTCP:LISTEN', '-nP']))
  }
  reportOperationalLog(profile)
}

/** Pauses the stuck main script through its inspector. */
async function reportMainScriptStack(listening) {
  const ports = [...listening.matchAll(/127\.0\.0\.1:(\d+)/g)].map(match => match[1])
  for (const port of ports) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const target = targets.find(candidate => candidate.type === 'node') ?? targets[0]
      if (!target?.webSocketDebuggerUrl || !/^ws:\/\/127\.0\.0\.1:\d+\/[\w-]+$/.test(target.webSocketDebuggerUrl))
        continue
      const socket = new WebSocket(target.webSocketDebuggerUrl)
      const frames = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no pause within 10s')), 10_000)
        socket.addEventListener('open', () => {
          socket.send(JSON.stringify({ id: 1, method: 'Debugger.enable' }))
          socket.send(JSON.stringify({ id: 2, method: 'Debugger.pause' }))
        })
        socket.addEventListener('message', event => {
          const message = JSON.parse(String(event.data))
          if (message.method !== 'Debugger.paused') return
          clearTimeout(timer)
          resolve(message.params.callFrames)
        })
        socket.addEventListener('error', () => reject(new Error('inspector socket error')))
      })
      console.error(
        `Main script stack (inspector ${port}):\n${frames
          .slice(0, 40)
          .map(
            frame =>
              `  at ${frame.functionName || '<anonymous>'} (${frame.url}:${frame.location.lineNumber + 1}:${frame.location.columnNumber + 1})`,
          )
          .join('\n')}`,
      )
      socket.close()
      return
    } catch (error) {
      console.error(`Inspector ${port} unavailable: ${error.message}`)
    }
  }
}

function reportOperationalLog(profile) {
  try {
    const logDirectory = path.join(profile, 'logs')
    for (const name of fs.readdirSync(logDirectory))
      console.error(`${name}:\n${fs.readFileSync(path.join(logDirectory, name), 'utf8').slice(-20_000)}`)
  } catch (error) {
    console.error(`No operational log: ${error.message}`)
  }
}

/** macOS writes a crash report a moment after the process dies. */
function reportMacCrashes(since) {
  const directory = path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports')
  if (!fs.existsSync(directory)) return
  for (const name of fs.readdirSync(directory)) {
    const file = path.join(directory, name)
    if (!name.startsWith('Watchtower') || fs.statSync(file).mtimeMs < since) continue
    console.error(`${name}:\n${fs.readFileSync(file, 'utf8').slice(0, 20_000)}`)
  }
}

/** Waits until the log tells a lost server from a connection that closed under a live one. */
async function connectionEndRecorded(profile) {
  await expect
    .poll(() =>
      readOperationalRecords(profile).some(
        ({ event, label }) => event === 'server.lost' || (event === 'server.connection.closed' && label === 'app'),
      ),
    )
    .toBe(true)
    .catch(() => console.error('Neither the shell nor the server recorded the end of the connection.'))
}

function readOperationalRecords(profile) {
  const logDirectory = path.join(profile, 'logs')
  return fs
    .readdirSync(logDirectory)
    .filter(name => name.startsWith('operational'))
    .flatMap(name =>
      fs
        .readFileSync(path.join(logDirectory, name), 'utf8')
        .split('\n')
        .filter(line => line.trim()),
    )
    .map(line => JSON.parse(line))
}

async function checkDefaultWorkspace(window, profile) {
  const workspace = window.locator('main[aria-label="Agent workspace"]')
  await expect(workspace).toBeVisible({ timeout: 30000 })
  await expect(workspace.getByRole('heading', { name: 'What should we work on?', exact: true })).toBeVisible()
  await expect(workspace.getByRole('combobox', { name: 'Project', exact: true })).toHaveText('No project')
  await expect(
    workspace.getByRole('region', { name: 'Selected task' }).getByRole('heading', { name: 'New chat', level: 1 }),
  ).toBeVisible()
  await expect(window.getByRole('button', { name: 'Switch application, Workspace' })).toBeVisible()

  await expect
    .poll(async () => (await window.evaluate(() => window.rpcProbe.call('workspace:status'))).state)
    .toBe('ready')
  const status = await window.evaluate(() => window.rpcProbe.call('workspace:status'))
  assert.equal(status.protocolVersion, 1)
  assert.equal(status.state, 'ready')
  assert.ok(Number.isSafeInteger(status.ownerEpoch) && status.ownerEpoch >= 1)
  assert.equal(status.highWatermark, 0, 'Opening the default Workspace must not start an agent Run')
  assert.equal(fs.statSync(path.join(profile, 'workspace.db')).isFile(), true)
  console.log('Packaged default Agent workspace and ready worker passed without starting an agent Run.')
}

async function checkWorkspace(app, window, profile, repository) {
  const packagedLayout = await app.evaluate(({ app: electronApp }) => {
    const fs = process.getBuiltinModule('fs')
    const path = process.getBuiltinModule('path')
    const archive = electronApp.getAppPath()
    return { archive, workerExists: fs.statSync(path.join(archive, 'out', 'server', 'workspace-worker.js')).isFile() }
  })
  assert.equal(path.basename(packagedLayout.archive), 'app.asar')
  assert.equal(packagedLayout.workerExists, true)
  const registration = { commandId: randomUUID(), path: repository, name: 'Packaged workspace fixture' }
  const task = { commandId: randomUUID(), title: 'Verify packaged workspace', description: 'No inference required.' }
  const result = await window.evaluate(
    async ({ registration, task }) => {
      const call = window.rpcProbe.call
      const registered = await call('workspace:registerProject', registration)
      const created = await call('workspace:createTask', { ...task, projectId: registered.project.id })
      return {
        registered,
        created,
        replayed: await call('workspace:registerProject', registration),
        projects: await call('workspace:listProjects', {}),
        tasks: await call('workspace:listTasks', { projectId: registered.project.id }),
        detail: await call('workspace:readTaskDetail', { taskId: created.taskId }),
        snapshot: await window.rpcProbe.streamFirst('workspace:events', { afterSequence: 0 }),
        status: await call('workspace:status'),
      }
    },
    { registration, task },
  )
  assert.equal(result.registered.commandId, registration.commandId)
  assert.equal(result.registered.replayed, false)
  assert.equal(result.registered.project.name, registration.name)
  assert.equal(result.replayed.commandId, registration.commandId)
  assert.equal(result.replayed.replayed, true)
  assert.deepEqual(result.replayed.project, result.registered.project)
  assert.equal(result.replayed.mainCheckout.id, result.registered.mainCheckout.id)
  assert.equal(result.created.commandId, task.commandId)
  assert.equal(result.created.replayed, false)
  assert.equal(result.projects.total, 1)
  assert.deepEqual(
    result.projects.items.map(project => project.id),
    [result.registered.project.id],
  )
  assert.equal(result.tasks.total, 1)
  assert.deepEqual(
    result.tasks.items.map(item => [item.id, item.title]),
    [[result.created.taskId, task.title]],
  )
  assert.equal(result.detail.task.id, result.created.taskId)
  assert.equal(result.detail.task.description, task.description)
  assert.equal(result.detail.totalConversations, 1)
  assert.equal(result.detail.conversations[0].id, result.created.conversationId)
  assert.deepEqual(result.snapshot, {
    protocolVersion: 1,
    _tag: 'Snapshot',
    throughSequence: 0,
    page: { events: [], highWatermark: 0, hasMore: false, nextAfterSequence: null },
  })
  assert.equal(fs.statSync(path.join(profile, 'workspace.db')).isFile(), true)
  assert.equal(result.status.protocolVersion, 1)
  assert.equal(result.status.state, 'ready')
  assert.ok(Number.isSafeInteger(result.status.ownerEpoch) && result.status.ownerEpoch >= 1)
  assert.equal(result.status.highWatermark, 0, 'Metadata-only acceptance must not start an agent Run')
  const scratch = await window.evaluate(async () => {
    const created = await window.rpcProbe.call('workspace:ensureScratchProject', {})
    const reused = await window.rpcProbe.call('workspace:ensureScratchProject', {})
    return { created, reused }
  })
  assert.equal(scratch.created.project.isScratch, true)
  assert.equal(scratch.created.project.name, 'No project')
  assert.deepEqual(scratch.reused.project, scratch.created.project)
  assert.equal(scratch.reused.mainCheckout.id, scratch.created.mainCheckout.id)
  assert.equal(scratch.created.mainCheckout.kind, 'directory')
  assert.equal(scratch.created.project.repositoryIdentity, undefined)
  assert.equal(fs.statSync(path.join(profile, 'workspace', 'scratch')).isDirectory(), true)
  assert.equal(fs.existsSync(path.join(profile, 'workspace', 'scratch', '.git')), false)
  console.log(
    'Packaged ASAR worker, project/task creation and reads, detail, command replay and event snapshot passed.',
  )
  return result.created.taskId
}

/** Covers the packaged node-pty, its unpacked native files and the macOS spawn helper. */
async function checkTerminal(window, taskId) {
  const terminal = { taskId, terminalId: 'term-1' }
  // The shell joins the two parts, so the marker matches its output and not the echoed command.
  const data = 'echo WT_PACKAGED_"TERMINAL"\r'
  await window.evaluate(
    async ({ terminal, data }) => {
      await window.rpcProbe.call('terminal:open', terminal)
      await window.rpcProbe.call('terminal:write', { ...terminal, data })
    },
    { terminal, data },
  )
  await expect
    .poll(
      async () =>
        (await window.evaluate(terminal => window.rpcProbe.streamFirst('terminal:attach', terminal), terminal)).data,
      { timeout: 60000 },
    )
    .toContain('WT_PACKAGED_TERMINAL')
  await window.evaluate(terminal => window.rpcProbe.call('terminal:close', terminal), terminal)
  console.log('Packaged terminal shell passed.')
}

async function closePackagedApp(app) {
  const child = app.process()
  const started = performance.now()
  let timer
  // Electron can exit while inherited Playwright pipes stay open on Windows.
  child.once('exit', () => {
    for (const stream of child.stdio) stream?.destroy()
  })
  try {
    await Promise.race([
      app.close(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Packaged close exceeded 15000ms')), 15000)
      }),
    ])
    assert.equal(child.exitCode, 0)
    assert.equal(child.signalCode, null)
    const elapsedMs = Math.round(performance.now() - started)
    assert.ok(elapsedMs < 15000)
    return elapsedMs
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    throw error
  } finally {
    clearTimeout(timer)
  }
}

function basenameFromUrl(url) {
  try {
    const segments = new URL(url).pathname.split('/').filter(Boolean)
    return segments.at(-1) ?? 'unloaded'
  } catch {
    return 'unloaded'
  }
}

async function inspectNativeWindows(app) {
  return app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .map(win => {
        const url = win.webContents.getURL()
        let basename = 'unloaded'
        try {
          basename = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? 'unloaded'
        } catch {
          // Keep diagnostics to an allowlisted basename even for non-URL pages.
        }
        const preferences = win.webContents.getLastWebPreferences()
        return {
          basename,
          visible: win.isVisible(),
          minimized: win.isMinimized(),
          webContentsId: win.webContents.id,
          security: {
            sandbox: preferences.sandbox,
            contextIsolation: preferences.contextIsolation,
            nodeIntegration: preferences.nodeIntegration,
          },
        }
      })
      .sort((left, right) => left.basename.localeCompare(right.basename)),
  )
}

async function installNativeWindowDiagnostics(app) {
  await app.evaluate(({ BrowserWindow, app: electronApp }) => {
    const key = '__watchtowerVerifyNativeWindowDiagnostics'
    if (globalThis[key]) return

    const trace = []
    const tracked = new WeakSet()
    const basename = win => {
      try {
        return new URL(win.webContents.getURL()).pathname.split('/').filter(Boolean).at(-1) ?? 'unloaded'
      } catch {
        return 'unloaded'
      }
    }
    const record = (win, event) => {
      let visible = false
      let minimized = false
      let destroyed = true
      try {
        destroyed = win.isDestroyed()
        if (!destroyed) {
          visible = win.isVisible()
          minimized = win.isMinimized()
        }
      } catch {
        // A close transition can invalidate a BrowserWindow between checks.
      }
      trace.push({
        elapsedMs: Math.round(performance.now()),
        event,
        basename: basename(win),
        visible,
        minimized,
        destroyed,
      })
      if (trace.length > 100) trace.shift()
    }
    const track = win => {
      if (tracked.has(win)) return
      tracked.add(win)
      for (const event of [
        'show',
        'hide',
        'focus',
        'blur',
        'minimize',
        'restore',
        'close',
        'closed',
        'ready-to-show',
      ]) {
        win.on(event, () => record(win, event))
      }
      record(win, 'attached')
    }

    for (const win of BrowserWindow.getAllWindows()) track(win)
    electronApp.on('browser-window-created', (_event, win) => track(win))
    globalThis[key] = trace
  })
}

async function nativeWindowDiagnostics(app) {
  return app.evaluate(() => globalThis.__watchtowerVerifyNativeWindowDiagnostics ?? [])
}

async function expectNativeVisibility(app, expect, basename, visible, phase) {
  const isVisible = async () =>
    (await inspectNativeWindows(app)).find(surface => surface.basename === basename)?.visible ?? false
  try {
    await expect.poll(isVisible).toBe(visible)
  } catch (cause) {
    const [inventory, events] = await Promise.all([inspectNativeWindows(app), nativeWindowDiagnostics(app)])
    throw new Error(
      `Packaged native visibility timed out during ${phase}: ${basename} expected visible=${visible}; ` +
        JSON.stringify({ inventory, events }),
      { cause },
    )
  }
}

function assertPackagedSurfaces(inventory, phase) {
  const expected = ['index.html', 'orb-panel.html', 'orb.html']
  const roles = inventory.map(surface => surface.basename)
  const safeInventory = inventory.map(({ basename, visible, minimized }) => ({ basename, visible, minimized }))
  assert.deepEqual(
    roles,
    expected,
    `${phase}: expected exactly one app, beacon, and panel window; ${JSON.stringify(safeInventory)}`,
  )
  for (const surface of inventory) {
    assert.deepEqual(
      surface.security,
      { sandbox: true, contextIsolation: true, nodeIntegration: false },
      `${phase}: unsafe web preferences for ${surface.basename}; ${JSON.stringify(safeInventory)}`,
    )
  }
}

async function pageForSurface(app, basename, expect) {
  await expect.poll(() => app.windows().some(page => basenameFromUrl(page.url()) === basename)).toBe(true)
  const page = app.windows().find(candidate => basenameFromUrl(candidate.url()) === basename)
  if (!page) throw new Error(`Packaged ${basename} page disappeared after navigation`)
  return page
}

async function main() {
  const options = parseOptions(process.argv.slice(2))
  if (options.help) {
    console.log('Usage: node scripts/verify-packaged.cjs [--executable <path>]')
    return
  }
  const executablePath = resolveExecutablePath(options)
  const profilePrefix = 'watchtower-packaged-'
  // Outside the checkout: a profile inside a Git repository turns off chats without a project (ADR 0047). The real path
  // keeps comparisons stable across /var symlinks and 8.3 short names.
  const fixtureRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), '.watchtower-packaged-'))
  const profile = path.join(fixtureRoot, `${profilePrefix}profile`)
  const repository = path.join(fixtureRoot, 'repository')
  fs.mkdirSync(profile)
  try {
    execFileSync('git', ['init', repository], { stdio: 'pipe', windowsHide: true })
    fs.writeFileSync(path.join(repository, 'README.md'), 'Packaged workspace fixture\n')
    execFileSync('git', ['add', '.'], { cwd: repository, stdio: 'pipe', windowsHide: true })
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Workspace Test',
        '-c',
        'user.email=workspace@example.invalid',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-m',
        'Initial fixture',
      ],
      { cwd: repository, stdio: 'pipe', windowsHide: true },
    )
    const providerFixture = prepareProviderFixture(profile)
    const args = [`--user-data-dir=${profile}`]
    if (process.platform === 'linux') args.unshift('--no-sandbox')
    const bootStarted = performance.now()
    const launchedAt = Date.now()
    const stallReport =
      process.platform === 'darwin'
        ? setTimeout(() => reportStalledMacLaunch(executablePath, profile), 45_000)
        : undefined
    const app = await electron
      .launch({
        executablePath,
        args,
        env: isolatedLaunchEnvironment(providerFixture.env),
        // The first launch of a freshly copied, ad-hoc signed universal app waits on the macOS code scan.
        timeout: process.platform === 'darwin' ? 180000 : 60000,
      })
      .catch(error => {
        reportOperationalLog(profile)
        throw error
      })
      .finally(() => clearTimeout(stallReport))
    let workspaceChecked = false
    try {
      const pageErrors = []
      const capturedPages = new WeakSet()
      const capturePageErrors = page => {
        if (capturedPages.has(page)) return
        capturedPages.add(page)
        page.on('pageerror', error =>
          pageErrors.push({ basename: basenameFromUrl(page.url()), message: error.message }),
        )
        // A window that drops its own connection can only say so in its console.
        page.on('console', message => {
          if (message.text().includes('rpc.connection.refused')) console.error(message.text())
        })
      }
      app.on('window', capturePageErrors)
      for (const page of app.windows()) capturePageErrors(page)
      const window = await app.firstWindow({ timeout: 60000 })
      capturePageErrors(window)
      await expect(window).toHaveTitle(/Watchtower/)
      await installRendererRpcProbe(window)
      // The first call waits for the worker to finish booting, which takes longer than a steady-state call.
      await window.evaluate(() => window.rpcProbe.call('cadence:set', { value: 'manual' }, 60000))
      const skip = window.getByRole('button', { name: 'Skip' })
      const retry = window.getByRole('button', { name: 'Retry' })
      await expect
        .poll(async () => (await retry.isVisible()) || (await skip.isVisible()), { timeout: 240000 })
        .toBe(true)
      assert.equal(await retry.isVisible(), false)
      await skip.click()
      await expect(skip).toBeHidden()
      await checkDefaultWorkspace(window, profile)
      console.log(
        `Packaged app boot passed: ${Math.round(performance.now() - bootStarted)}ms (existing launch/scan budgets unchanged).`,
      )
      await checkRendererRpc(window)
      await window.getByRole('button', { name: 'Switch application, Workspace' }).click()
      await window.getByRole('menuitem', { name: /^Analytics/ }).click()
      // The first visit to Analytics opens a modal tour that hides the shell.
      await skip.click()
      await expect(skip).toBeHidden()
      await expect(window.getByRole('button', { name: 'Switch application, Analytics' })).toBeVisible()
      await window.getByRole('button', { name: 'Sessions', exact: true }).click()
      await expect(
        window
          .getByRole('textbox', { name: 'Search sessions' })
          .or(window.getByText('No sessions in this range yet.', { exact: true }))
          .first(),
      ).toBeVisible({ timeout: 30000 })
      await window.getByRole('button', { name: 'Models', exact: true }).click()
      await expect(window.getByRole('tab', { name: 'By model' })).toBeVisible({ timeout: 30000 })
      await window.getByRole('button', { name: 'Overview', exact: true }).click()
      await expect(window.getByText('Total spend', { exact: true })).toBeVisible({ timeout: 30000 })
      await window.getByRole('button', { name: 'Spend', exact: true }).click()
      await expect(window.getByText('Daily spend by model', { exact: true })).toBeVisible({ timeout: 30000 })
      await window.getByRole('button', { name: 'Compare', exact: true }).click()
      await expect(
        window
          .getByLabel('Models being compared')
          .or(window.getByText('Need at least two models with usage in this range to compare.', { exact: true }))
          .first(),
      ).toBeVisible({ timeout: 30000 })
      await window.getByRole('button', { name: 'Pull requests', exact: true }).click()
      await expect(window.getByText('Pull request spend', { exact: true })).toBeVisible({ timeout: 30000 })
      await window.getByRole('button', { name: 'Optimize', exact: true }).click()
      await expect(window.getByText('Setup health', { exact: true })).toBeVisible({ timeout: 30000 })
      await window.getByRole('tab', { name: 'Outcomes', exact: true }).click()
      await expect(window.getByRole('heading', { name: 'Delivery evidence', exact: true })).toBeVisible({
        timeout: 30000,
      })
      await window.getByRole('tab', { name: 'Reverts', exact: true }).click()
      await expect(window.getByRole('heading', { name: 'Sessions with reverted changes' })).toBeVisible({
        timeout: 30000,
      })
      await window.getByRole('button', { name: 'Coach & Skills', exact: true }).click()
      await expect(
        window.getByRole('region', { name: 'Coach & Skills' }).getByRole('textbox', { name: 'Prompt' }),
      ).toBeVisible({ timeout: 30000 })
      const migratedPayloads = await window.evaluate(async () => {
        const scope = { period: 'lifetime' }
        return {
          optimize: await window.rpcProbe.call('optimize:view', { scope }),
          yield: await window.rpcProbe.call('optimize:yield', { scope }),
          skills: await window.rpcProbe.call('skills:view', { scope }),
        }
      })
      assert.ok(migratedPayloads.optimize && Array.isArray(migratedPayloads.optimize.findings))
      assert.ok(migratedPayloads.yield && Array.isArray(migratedPayloads.yield.details))
      assert.ok(migratedPayloads.skills && Array.isArray(migratedPayloads.skills.drafts))
      const sessionPayloads = await window.evaluate(async () => {
        const projects = await window.rpcProbe.call('store:projects')
        const sessions = await window.rpcProbe.call('store:sessions', { filter: {} })
        const detail = sessions.length
          ? await window.rpcProbe.call('store:session', { sessionId: sessions[0].sessionId, sourceId: 1 })
          : null
        const term = detail?.turns
          .find(turn => turn.userMessage.trim())
          ?.userMessage.trim()
          .slice(0, 24)
        return {
          projects,
          sessions,
          detail,
          term,
          hits: term ? await window.rpcProbe.call('store:search', { query: term }) : [],
          missing: await window.rpcProbe.call('store:session', { sessionId: 'watchtower-packaged-missing-session' }),
          blank: await window.rpcProbe.call('store:search', { query: '  \t ' }),
        }
      })
      assert.ok(Array.isArray(sessionPayloads.projects) && sessionPayloads.projects.length > 0)
      assert.ok(Array.isArray(sessionPayloads.sessions) && sessionPayloads.sessions.length > 0)
      assert.equal(sessionPayloads.detail?.sessionId, sessionPayloads.sessions[0].sessionId)
      assert.ok(sessionPayloads.detail.turns.length > 0)
      assert.ok(sessionPayloads.term)
      assert.ok(sessionPayloads.hits.length > 0)
      assert.ok(
        sessionPayloads.hits.every(hit => hit.snippet.toLowerCase().includes(sessionPayloads.term.toLowerCase())),
      )
      assert.equal(sessionPayloads.missing, null)
      assert.deepEqual(sessionPayloads.blank, [])
      console.log(
        'Packaged project/session rows, targeted detail, positive search, missing detail and blank search RPC passed.',
      )
      const userData = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'))
      assert.equal(path.resolve(userData), path.resolve(profile))
      const resourcesPath = await app.evaluate(() => process.resourcesPath)
      const runtimeExecutablePath = await app.evaluate(() => process.execPath)
      assert.ok(fs.statSync(runtimeExecutablePath).isFile(), 'Electron runtime executable is missing')
      const proxyEntryPath = ledgerMcpProxyEntry(resourcesPath)
      const exportFolder = path.join(profile, 'exports', 'usage')
      const jsonPath = path.join(profile, 'exports', 'usage.json')
      const exports = await window.evaluate(
        async ({ csv, json }) => ({
          csv: await window.rpcProbe.call('export', { format: 'csv', destination: csv }),
          json: await window.rpcProbe.call('export', { format: 'json', destination: json }),
        }),
        { csv: exportFolder, json: jsonPath },
      )
      assert.deepEqual(exports.csv, { ok: true, path: exportFolder })
      assert.deepEqual(exports.json, { ok: true, path: jsonPath })
      const report = JSON.parse(fs.readFileSync(jsonPath, 'utf8'))
      assert.equal(report.schema, 'watchtower.export.v1')
      assert.ok(Array.isArray(report.records) && report.records.length > 0)
      assert.ok(
        fs.readFileSync(path.join(exportFolder, 'README.txt'), 'utf8').includes(`Currency:  ${report.currency.code}`),
      )
      assert.ok(fs.existsSync(path.join(exportFolder, '.watchtower-export')))
      assert.equal(fs.readdirSync(exportFolder).length, 11)
      const config = await window.evaluate(async () => {
        const name = 'watchtower-wave20-gate-model'
        const call = window.rpcProbe.call
        const cadence = await call('cadence:get')
        const manual = await call('cadence:set', { value: 'manual' })
        const restoredCadence = await call('cadence:set', { value: cadence })
        const aliasReceipt = await call('models:addAlias', { model: ` ${name} `, aliasOf: ' target-model ' })
        const aliases = await call('models:getAliases')
        const priceReceipt = await call('models:setPrice', {
          model: ` ${name} `,
          inputPricePerMillion: 0,
          outputPricePerMillion: 2,
        })
        const prices = await call('models:getPriceOverrides')
        const removeAliasReceipt = await call('models:removeAlias', { model: ` ${name} ` })
        const removePriceReceipt = await call('models:removePriceOverride', { model: ` ${name} ` })
        const remainingAliases = await call('models:getAliases')
        const remainingPrices = await call('models:getPriceOverrides')
        const dismissal = await call('skills:dismiss', { source: 'bash', name: 'wave20-gate', reason: 'fixture' })
        const status = await call('store:status')
        const startup = await call('ledger-mcp:startup:set', { mode: 'on-demand' })
        const invalid = await call('models:setPrice', {
          model: name,
          inputPricePerMillion: -1,
          outputPricePerMillion: 0,
        }).then(
          () => ({ accepted: true }),
          error => ({ accepted: false, error: error.rpcError }),
        )
        return {
          name,
          manual,
          cadence,
          restoredCadence,
          aliasReceipt,
          priceReceipt,
          removeAliasReceipt,
          removePriceReceipt,
          aliases,
          prices,
          remainingAliases,
          remainingPrices,
          dismissal,
          status,
          startup,
          invalid,
        }
      })
      assert.equal(config.manual, 'manual')
      assert.equal(config.restoredCadence, config.cadence)
      for (const receipt of [
        config.aliasReceipt,
        config.priceReceipt,
        config.removeAliasReceipt,
        config.removePriceReceipt,
      ]) {
        assert.equal(receipt.ok, true)
        assert.ok(Number.isInteger(receipt.configRevision))
      }
      assert.ok(config.aliases.some(alias => alias.model === config.name && alias.aliasOf === 'target-model'))
      assert.ok(
        config.prices.some(
          price => price.model === config.name && price.inputPricePerMillion === 0 && price.outputPricePerMillion === 2,
        ),
      )
      assert.ok(!config.remainingAliases.some(alias => alias.model === config.name))
      assert.ok(!config.remainingPrices.some(price => price.model === config.name))
      assert.deepEqual(config.dismissal, { ok: true })
      assert.equal(config.status.scanned, true)
      assert.equal(config.startup.startupMode, 'on-demand')
      assert.equal(config.invalid.accepted, false)
      assert.deepEqual(config.invalid.error, {
        _tag: 'ConfigRpcError',
        code: 'command-failed',
        message: 'Configuration command failed',
      })
      console.log(
        'Packaged configuration ports passed: cadence, aliases and price CRUD, zero price, dismissal, startup, source status and failed validation.',
      )
      const inspection = await window.evaluate(async () => {
        const call = window.rpcProbe.call
        const { items } = await call('workspace:listConnections', {})
        const connection =
          items.find(item => item.provenance === 'bundled' && item.harnessKind === 'codex') ??
          items.find(item => item.provenance === 'bundled' && item.harnessKind === 'claude') ??
          items.find(item => item.provenance === 'bundled')
        if (!connection) return { skipped: true }
        const result = await call('workspace:inspectConnection', { connectionId: connection.connectionId }).then(
          inspected => ({ ok: true, inspected }),
          error => ({ ok: false, error: String(error?.rpcError?.message ?? error?.message ?? error) }),
        )
        return { kind: connection.harnessKind, connectionId: connection.connectionId, result }
      })
      assert.notEqual(
        inspection.skipped,
        true,
        'Packaged Workspace connection inspection requires a detected bundled harness connection',
      )
      assert.equal(typeof inspection.result.ok, 'boolean')
      if (inspection.result.ok) {
        const wire = JSON.stringify(inspection.result.inspected)
        assert.equal(inspection.result.inspected.connectionId, inspection.connectionId)
        assert.ok(wire.length < 64 * 1024)
        assert.ok(!wire.includes('token='))
      } else {
        assert.equal(typeof inspection.result.error, 'string')
        assert.ok(inspection.result.error.length < 700)
        assert.ok(!inspection.result.error.includes('token='))
      }
      console.log(
        'Packaged Workspace connection inspection settled with bounded wire data:',
        inspection.kind,
        inspection.result.ok ? 'success' : 'expected failure',
      )
      const protectedFolder = path.join(profile, 'exports', 'protected')
      fs.mkdirSync(protectedFolder)
      const protectedFile = path.join(protectedFolder, 'keep.txt')
      fs.writeFileSync(protectedFile, 'untouched')
      const refused = await window.evaluate(
        async target => window.rpcProbe.call('export', { format: 'csv', destination: target }),
        protectedFolder,
      )
      assert.equal(refused.ok, false)
      assert.equal(typeof refused.error, 'string')
      assert.equal(fs.readFileSync(protectedFile, 'utf8'), 'untouched')
      console.log(
        'Packaged export CSV/JSON, marker/schema/currency coherence, protected destination and main-owned Workspace connection RPC passed.',
      )
      // The RPC Settings uses to copy the Local MCP config.
      const connection = await window.evaluate(() => window.rpcProbe.call('ledger-mcp:connection'))
      const server = JSON.parse(connection.config).mcpServers['watchtower-ledger']
      assert.equal(server.type, 'http')
      assert.equal(server.url, connection.url)
      assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
      const bearer = /^Bearer (\S+)$/.exec(server.headers?.Authorization)
      assert.ok(bearer, 'Packaged Local MCP config is missing bearer authorization')
      await checkMcpHttp(server.url, server.headers)
      await checkMcp(runtimeExecutablePath, proxyEntryPath, server.url, bearer[1])
      const cleared = await window.evaluate(async () => {
        const call = window.rpcProbe.call
        await call('cadence:set', { value: 'manual' })
        const selected = await call('currency:set', { code: 'EUR' })
        const cached = await call('currency:get')
        const invalid = await call('currency:set', { code: ' eur ' }).then(
          () => ({ accepted: true }),
          error => ({ accepted: false, error: error.rpcError }),
        )
        await call('currency:set', { code: 'USD' })
        const aliasReceipt = await call('models:addAlias', {
          model: 'wave20-clear-config',
          aliasOf: 'target-model',
        })
        const priceReceipt = await call('models:setPrice', {
          model: 'wave20-clear-config',
          inputPricePerMillion: 0,
          outputPricePerMillion: 2,
        })
        // Clear reclaims SQLite storage and measures the profile; SQLite may wait five seconds per busy statement.
        const clearStarted = performance.now()
        const info = await call('settings:clear', null, 30000)
        const clearElapsedMs = Math.round(performance.now() - clearStarted)
        return {
          selected,
          cached,
          invalid,
          info,
          clearElapsedMs,
          aliasReceipt,
          priceReceipt,
          currency: await call('currency:get'),
          cadence: await call('cadence:get'),
          aliases: await call('models:getAliases'),
          prices: await call('models:getPriceOverrides'),
          startup: await call('ledger-mcp:status'),
          status: await call('store:status'),
          projects: await call('store:projects'),
          sessions: await call('store:sessions', { filter: {} }),
        }
      })
      assert.equal(cleared.selected.code, 'EUR')
      assert.equal(cleared.cached.code, 'EUR')
      assert.equal(cleared.invalid.accepted, false)
      assert.deepEqual(cleared.invalid.error, {
        _tag: 'ConfigRpcError',
        code: 'command-failed',
        message: 'Configuration command failed',
      })
      assert.equal(path.resolve(cleared.info.settings.dataDir), path.resolve(profile))
      assert.ok(Number.isInteger(cleared.info.ledgerGeneration))
      for (const receipt of [cleared.aliasReceipt, cleared.priceReceipt]) {
        assert.equal(receipt.ok, true)
        assert.ok(Number.isInteger(receipt.configRevision))
      }
      assert.equal(cleared.cadence, 'manual')
      assert.deepEqual(cleared.currency, { code: 'USD', symbol: '$', rate: 1 })
      assert.ok(
        cleared.aliases.some(alias => alias.model === 'wave20-clear-config' && alias.aliasOf === 'target-model'),
      )
      assert.ok(cleared.prices.some(price => price.model === 'wave20-clear-config' && price.inputPricePerMillion === 0))
      assert.equal(cleared.startup.startupMode, 'on-demand')
      assert.equal(cleared.status.scanned, false)
      assert.deepEqual(cleared.projects, [])
      assert.deepEqual(cleared.sessions, [])
      console.log(
        'Packaged currency select/cache/validation and clear/reclaim RPC passed; facts cleared, config retained.',
        `Clear/reclaim and size measurement: ${cleared.clearElapsedMs}ms.`,
      )

      const taskId = await checkWorkspace(app, window, profile, repository)
      workspaceChecked = true
      await checkTerminal(window, taskId)

      // Close the native window: a renderer `window.close()` would destroy the page instead of hiding it.
      await app.evaluate(({ BrowserWindow }) => {
        const main = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('index.html'))
        if (!main) throw new Error('Packaged main BrowserWindow is missing')
        if (main.isMinimized()) main.restore()
        main.show()
      })
      await expect
        .poll(async () => (await inspectNativeWindows(app)).find(surface => surface.basename === 'index.html')?.visible)
        .toBe(true)

      await installNativeWindowDiagnostics(app)

      const orbPagePromise = pageForSurface(app, 'orb.html', expect)
      const panelPagePromise = pageForSurface(app, 'orb-panel.html', expect)
      await app.evaluate(({ BrowserWindow }) => {
        const main = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('index.html'))
        if (!main) throw new Error('Packaged main BrowserWindow is missing before close')
        main.close()
      })
      const [orb, panel] = await Promise.all([orbPagePromise, panelPagePromise])
      await expectNativeVisibility(app, expect, 'index.html', false, 'main window close')
      const beaconButton = orb.getByRole('button', { name: /Watchtower panel/ })
      await expect(beaconButton).toBeVisible({ timeout: 30000 })
      await expect(panel.getByText('Spend over time', { exact: true })).toBeVisible({ timeout: 60000 })

      // The first-close peek can open between pointer-down and pointer-up, so let it finish first.
      await expect
        .poll(
          async () => (await inspectNativeWindows(app)).find(surface => surface.basename === 'orb-panel.html')?.visible,
          {
            timeout: 60000,
          },
        )
        .toBe(true)
      await expect(panel.getByText(/^Still watching in the background/)).toBeVisible()
      await expect
        .poll(
          async () => (await inspectNativeWindows(app)).find(surface => surface.basename === 'orb-panel.html')?.visible,
          {
            timeout: 15000,
          },
        )
        .toBe(false)
      await orb.getByRole('button', { name: 'Show Watchtower panel', exact: true }).click()
      await expectNativeVisibility(app, expect, 'orb-panel.html', true, 'beacon open')
      const backgroundInventory = await inspectNativeWindows(app)
      assertPackagedSurfaces(backgroundInventory, 'backgrounded')

      await panel.getByRole('button', { name: /^See overview/ }).click()
      await expectNativeVisibility(app, expect, 'index.html', true, 'See overview navigation')
      await expect(window.getByText('Total spend', { exact: true })).toBeVisible({ timeout: 30000 })
      await expectNativeVisibility(app, expect, 'orb.html', false, 'orb hide after See overview')
      const restoredInventory = await inspectNativeWindows(app)
      assertPackagedSurfaces(restoredInventory, 'restored')
      assert.deepEqual(
        restoredInventory.map(surface => [surface.basename, surface.webContentsId]),
        backgroundInventory.map(surface => [surface.basename, surface.webContentsId]),
        'the app, beacon, and panel BrowserWindows must be reused after panel navigation',
      )

      assert.deepEqual(pageErrors, [])
      console.log(
        `Packaged ${process.platform} boot, RPC/SQL/MCP/export/FX/clear flows, and one reused app/beacon/panel with sandboxed renderers passed.`,
      )
    } catch (error) {
      if (String(error).includes('RPC connection closed')) await connectionEndRecorded(profile)
      // Only the operational log tells what the app was doing when a check failed.
      reportOperationalLog(profile)
      if (process.platform === 'darwin') reportMacCrashes(launchedAt)
      throw error
    } finally {
      for (const page of app.windows()) {
        await page.evaluate(() => globalThis.rpcProbe?.dispose()).catch(() => {})
      }
      const closeMs = await closePackagedApp(app)
      if (workspaceChecked) {
        const records = readOperationalRecords(profile).filter(record => record.event === 'workspace.close')
        assert.equal(records.length, 1)
        assert.equal(records[0].level, 'info')
        assert.equal(records[0].outcome, 'success')
        assert.equal(records[0].code, 'cleanup-confirmed')
        console.log(`Packaged workspace clean shutdown and operational log passed: ${closeMs}ms (15000ms budget).`)
      }
    }
  } finally {
    const resolvedProfile = path.resolve(profile)
    assert.ok(path.basename(resolvedProfile).startsWith(profilePrefix))
    assert.equal(path.dirname(resolvedProfile), fixtureRoot)
    assert.notEqual(resolvedProfile, path.parse(resolvedProfile).root)
    fs.rmSync(fixtureRoot, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
