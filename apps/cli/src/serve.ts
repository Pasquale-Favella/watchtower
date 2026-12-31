import { createRequire } from 'node:module'

import { type ServerFatalCode, serverProcessLineSchema } from '@watchtower/shared/rpc/host'
import * as Config from 'effect/Config'
import * as Effect from 'effect/Effect'
import * as ChildProcess from 'effect/process/ChildProcess'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'

import { CliFailure } from './failure.js'
import { printActivity, printLine } from './terminal.js'
import { userPath } from './user-path.js'
import { CLI_VERSION } from './version.js'

const FATAL_MESSAGES: Record<ServerFatalCode, string> = {
  'bootstrap-invalid': 'The server did not accept its settings.',
  'data-dir-locked':
    'Another Watchtower already uses this data folder. Close the desktop app, or pass another --data-dir.',
  'start-failed': 'The server could not start. See logs/operational.log in the data folder.',
  'boot-failed': 'The server could not open its data. See logs/operational.log in the data folder.',
}

/** Longer than the server's own limit for a clean shutdown. */
const FORCE_STOP_AFTER = '16 seconds'

const decodeProcessLine = Schema.decodeUnknownEffect(Schema.fromJsonString(serverProcessLineSchema))

/** Runs the server until it exits or this command is interrupted. */
export const serve = Effect.fn('Serve.run')(function* (options: { readonly dataDir: string; readonly port: number }) {
  const entry = yield* Effect.try({
    try: () => createRequire(import.meta.url).resolve('watchtower-server/bin'),
    catch: () => CliFailure.failed('The Watchtower server is not installed next to this command.'),
  })
  const server = yield* ChildProcess.make(
    process.execPath,
    [
      entry,
      '--data-dir',
      options.dataDir,
      '--port',
      String(options.port),
      '--app-version',
      CLI_VERSION,
      '--stop-with-stdin',
    ],
    {
      extendEnv: true,
      ...(process.platform === 'win32' ? {} : { env: { PATH: userPath(yield* Config.String('PATH')) } }),
      // Closes with this process however it ends, and the server stops with it.
      stdin: 'pipe',
      stderr: 'ignore',
      killSignal: 'SIGTERM',
      forceKillAfter: FORCE_STOP_AFTER,
    },
  )
  // The Listening line carries the tokens, so it is never echoed.
  yield* server.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.mapEffect(line => decodeProcessLine(line)),
    Stream.runForEach(
      Effect.fnUntraced(function* (line) {
        if (line._tag === 'Fatal') return yield* CliFailure.failed(FATAL_MESSAGES[line.code])
        yield* printLine(`Watchtower is running on this machine, port ${line.port}. Data: ${options.dataDir}`)
        yield* printActivity('Press Ctrl+C to stop. Agents and terminals stop with it.')
      }),
    ),
  )
  // A server killed by a signal has no exit code.
  const code = yield* server.exitCode.pipe(Effect.orElseSucceed(() => null))
  if (code !== 0) return yield* CliFailure.failed('The server stopped unexpectedly.')
}, Effect.scoped)
