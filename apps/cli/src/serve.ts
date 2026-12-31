import { createRequire } from 'node:module'

import { type ServerFatalCode, serverProcessLineSchema } from '@watchtower/shared/rpc/host'
import { PREFERRED_PORT } from '@watchtower/shared/rpc/web'
import * as Config from 'effect/Config'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Option from 'effect/Option'
import * as Path from 'effect/Path'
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
export const serve = Effect.fn('Serve.run')(function* (options: {
  readonly dataDir: string
  readonly port: Option.Option<number>
}) {
  const entry = yield* Effect.try({
    try: () => createRequire(import.meta.url).resolve('watchtower-server/bin'),
    catch: () => CliFailure.failed('The Watchtower server is not installed next to this command.'),
  })
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  // The app's own interface, when it was built next to this command.
  const webRoot = path.resolve(path.dirname(entry), '..', '..', 'desktop', 'out', 'renderer')
  const hasWeb = yield* Effect.orElseSucceed(fs.exists(path.join(webRoot, 'index.html')), () => false)
  const server = yield* ChildProcess.make(
    process.execPath,
    [
      entry,
      '--data-dir',
      options.dataDir,
      '--app-version',
      CLI_VERSION,
      ...Option.match(options.port, { onNone: () => [], onSome: port => ['--port', String(port)] }),
      ...(hasWeb ? ['--web-root', webRoot] : []),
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
        if (hasWeb && Option.isNone(options.port) && line.port !== PREFERRED_PORT)
          yield* printActivity(
            `Another program uses port ${PREFERRED_PORT}, so browsers and phones cannot connect. Stop it and start again, or pass --port.`,
          )
        yield* printActivity('Press Ctrl+C to stop. Agents and terminals stop with it.')
      }),
    ),
  )
  // A server killed by a signal has no exit code.
  const code = yield* server.exitCode.pipe(Effect.orElseSucceed(() => null))
  if (code !== 0) return yield* CliFailure.failed('The server stopped unexpectedly.')
}, Effect.scoped)
