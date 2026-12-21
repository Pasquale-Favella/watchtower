import { type ChildProcess, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

import type { ServerBootstrap } from '@watchtower/shared/rpc/host'

/** The Watchtower server has this long to open its endpoint; the db-worker boots after it listens. */
const START_TIMEOUT_MS = 30_000

export interface LaunchServerOptions {
  /** The bundled server entry (`out/server/bin.js`). */
  readonly entry: string
  /** Electron's own binary: run as Node, it carries the native modules built for Electron's ABI. */
  readonly execPath: string
  readonly bootstrap: ServerBootstrap
  /** Echo the server's development log (its stderr) here; packaged builds discard it. */
  readonly onLog?: (chunk: Buffer) => void
  readonly startTimeoutMs?: number
}

export interface ServerProcess {
  readonly port: number
  readonly pid: number | undefined
  /** Settles with the exit code (null when killed) once the process exits. */
  readonly exited: Promise<number | null>
  /** Closes the server's stdin (its shutdown request), then kills it if it outlives `timeoutMs`. */
  readonly stop: (timeoutMs: number) => Promise<void>
  /** A fatal boot error the server reported after listening, if any. */
  readonly fatal: () => string | undefined
}

export class ServerLaunchError extends Error {
  override readonly name = 'ServerLaunchError'
}

/**
 * Starts the Watchtower server as a child process (ADR 0060): the bootstrap, with its connection tokens, goes over
 * stdin and never through the environment, which every agent process would inherit. The first stdout line names the
 * port; the end of stdin asks the server to shut down, so an exiting shell never leaves it behind.
 */
export function launchServer(options: LaunchServerOptions): Promise<ServerProcess> {
  const child: ChildProcess = spawn(options.execPath, [options.entry, '--stdio-bootstrap'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const exited = new Promise<number | null>(resolve => {
    child.once('exit', code => resolve(code))
    child.once('error', () => resolve(null))
  })
  child.stderr?.on('data', (chunk: Buffer) => options.onLog?.(chunk))
  let fatal: string | undefined

  const stop = async (timeoutMs: number): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return
    child.stdin?.end()
    const timer = new Promise<'timeout'>(resolve => setTimeout(() => resolve('timeout'), timeoutMs).unref())
    if ((await Promise.race([exited, timer])) === 'timeout') {
      child.kill()
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 1_000).unref())])
    }
  }

  return new Promise<ServerProcess>((resolve, reject) => {
    let settled = false
    const fail = (message: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.kill()
      reject(new ServerLaunchError(message))
    }
    const timer = setTimeout(
      () => fail('The Watchtower server did not start in time.'),
      options.startTimeoutMs ?? START_TIMEOUT_MS,
    )
    child.once('error', error => fail(`The Watchtower server could not start: ${error.message}`))
    child.once('exit', code => fail(fatal ?? `The Watchtower server exited during startup (code ${code}).`))
    const lines = createInterface({ input: child.stdout! })
    lines.on('line', line => {
      let message: { readonly _tag?: unknown; readonly port?: unknown; readonly message?: unknown }
      try {
        message = JSON.parse(line) as typeof message
      } catch {
        return
      }
      if (message._tag === 'Fatal') {
        fatal = typeof message.message === 'string' ? message.message : 'The Watchtower server failed.'
        fail(fatal)
        return
      }
      if (message._tag === 'Listening' && typeof message.port === 'number' && !settled) {
        settled = true
        clearTimeout(timer)
        resolve({ port: message.port, pid: child.pid, exited, stop, fatal: () => fatal })
      }
    })
    try {
      child.stdin!.write(`${JSON.stringify(options.bootstrap)}\n`)
    } catch {
      fail('The Watchtower server could not receive its bootstrap.')
    }
  })
}
