import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

import * as NodeServices from '@effect/platform-node/NodeServices'
import { logCodeFor, safeLogOperationalEvent } from '@watchtower/infrastructure/logging/operational-log'
import {
  type ServerBootstrap,
  serverBootstrapSchema,
  type ServerFatalCode,
  type ServerProcessLine,
  serverProcessLineSchema,
} from '@watchtower/shared/rpc/host'
import { PREFERRED_PORT } from '@watchtower/shared/rpc/web'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import { lockDataDirectory, readBootId } from './data-directory-lock.js'
import { startServer } from './server.js'
import { publishEndpoint, withdrawEndpoint } from './transport/endpoint-file.js'
import { generateServerTokens } from './transport/tokens.js'

/**
 * The desktop shell runs this with `--stdio-bootstrap`: the first stdin line is the bootstrap, and
 * the end of stdin shuts the server down. Standalone it takes `--data-dir`, `--port`, `--app-path`,
 * `--app-version` and `--web-root`. Stdout carries only JSON lines for the launcher (ADR 0060).
 */

/** Cuts a longer shutdown short: it must fit the shell's quit budget. */
const FORCED_EXIT_MS = 14_000

const decodeBootstrap = Schema.decodeUnknownSync(Schema.fromJsonString(serverBootstrapSchema))
const encodeLine = Schema.encodeSync(Schema.fromJsonString(serverProcessLineSchema))

function emit(line: ServerProcessLine): void {
  process.stdout.write(`${encodeLine(line)}\n`)
}

class ServerStartFailure extends Error {
  constructor(readonly code: ServerFatalCode) {
    super(code)
  }
}

/** The directory whose `node_modules` holds this server's packages. */
function installationRoot(): string {
  return resolve(dirname(createRequire(import.meta.url).resolve('node-pty/package.json')), '..', '..')
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

function readFirstLine(): Promise<string> {
  return new Promise((done, fail) => {
    const lines = createInterface({ input: process.stdin })
    lines.once('line', line => {
      // Resolve first: closing the interface emits 'close' synchronously.
      done(line)
      lines.close()
    })
    lines.once('close', () => fail(new Error('stdin closed before the bootstrap')))
  })
}

async function loadBootstrap(): Promise<{ readonly bootstrap: ServerBootstrap; readonly fromShell: boolean }> {
  if (process.argv.includes('--stdio-bootstrap')) {
    try {
      return { bootstrap: decodeBootstrap(await readFirstLine()), fromShell: true }
    } catch {
      throw new ServerStartFailure('bootstrap-invalid')
    }
  }
  const dataDir = argument('--data-dir')
  if (!dataDir) {
    process.stderr.write('Pass --data-dir <directory>, or --stdio-bootstrap when a shell launches the server.\n')
    throw new ServerStartFailure('bootstrap-invalid')
  }
  return {
    fromShell: false,
    bootstrap: {
      version: 1,
      dataDir: resolve(dataDir),
      appPath: resolve(argument('--app-path') ?? installationRoot()),
      appVersion: argument('--app-version') ?? '0.0.0-dev',
      documentsDir: join(homedir(), 'Documents'),
      downloadsDir: join(homedir(), 'Downloads'),
      isPackaged: false,
      tokens: generateServerTokens(),
    },
  }
}

/**
 * One server per data directory because the ledger has a single writer (ADR 0023). A lock left by a
 * dead process is taken over.
 */
async function main(): Promise<void> {
  // The shell sets this to start us; a child must not inherit it, or an Electron app opened from a
  // terminal would run as Node.
  delete process.env.ELECTRON_RUN_AS_NODE
  // A packaged shell discards stderr, so a crash must leave its code in the log before the process dies.
  process.on('uncaughtExceptionMonitor', error =>
    safeLogOperationalEvent('error', 'server.crash', { code: logCodeFor(error, 'uncaught') }),
  )
  const { bootstrap, fromShell } = await loadBootstrap()
  await mkdir(bootstrap.dataDir, { recursive: true })
  const unlock = await lockDataDirectory(bootstrap.dataDir, await readBootId())
  if (!unlock) throw new ServerStartFailure('data-dir-locked')
  let listeningPort = 0
  const server = await startServer({
    bootstrap,
    port: Number.parseInt(argument('--port') ?? '', 10) || (fromShell ? 0 : PREFERRED_PORT),
    portIsPreference: !fromShell && argument('--port') === undefined,
    expectHost: fromShell,
    webRoot: fromShell ? undefined : argument('--web-root'),
    onListening: port => {
      listeningPort = port
      if (fromShell) emit({ _tag: 'Listening', port })
    },
    onFatal: code => emit({ _tag: 'Fatal', code }),
  })
  let stopping = false
  const stop = (code: string): void => {
    if (stopping) return
    stopping = true
    safeLogOperationalEvent('info', 'server.stop', { code })
    setTimeout(() => process.exit(1), FORCED_EXIT_MS).unref()
    void server.shutdown()
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  // The shell closes stdin to ask for a shutdown, and an exiting shell closes it too.
  if (fromShell) {
    process.stdin.once('end', () => stop('stdin-closed'))
    process.stdin.once('close', () => stop('stdin-closed'))
    process.stdin.resume()
  }
  if (!fromShell) {
    const endpoint = {
      version: 1,
      pid: process.pid,
      port: listeningPort,
      token: bootstrap.tokens.app,
      appVersion: bootstrap.appVersion,
    } as const
    await Effect.runPromise(publishEndpoint(bootstrap.dataDir, endpoint).pipe(Effect.provide(NodeServices.layer)))
    emit({ _tag: 'Listening', port: listeningPort, tokens: bootstrap.tokens })
  }
  let code = 0
  try {
    await server.closed
  } catch {
    code = 1
  }
  if (!fromShell)
    await Effect.runPromise(withdrawEndpoint(bootstrap.dataDir).pipe(Effect.ignore, Effect.provide(NodeServices.layer)))
  await unlock().catch(() => undefined)
  process.exit(code)
}

main().catch(error => {
  emit({ _tag: 'Fatal', code: error instanceof ServerStartFailure ? error.code : 'start-failed' })
  process.exit(1)
})
