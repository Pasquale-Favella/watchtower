import { homedir } from 'node:os'

import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'

import { nodePtySpawner } from '../src/terminal/pty.js'

const MARKER = '864192'
/** The shell computes the marker, so reading it back proves the shell ran rather than echoed its command line. */
const command =
  process.platform === 'win32'
    ? { file: 'cmd.exe', args: ['/d', '/c', 'set /a 123456*7'] }
    : { file: '/bin/sh', args: ['-c', 'echo $((123456*7))'] }

describe('node-pty spawner', () => {
  // The macOS CI job runs this against a fresh install, where node-pty's spawn helper is not executable yet.
  it.live('runs a shell in a real pseudo-terminal and reads its output back', () =>
    Effect.gen(function* () {
      const output = yield* Deferred.make<string>()
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const pty = nodePtySpawner.spawn(command.file, command.args, {
            cols: 80,
            rows: 24,
            cwd: homedir(),
            env: Object.fromEntries(
              Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
            ),
          })
          let received = ''
          pty.onData(data => {
            received += data
            if (received.includes(MARKER)) Deferred.doneUnsafe(output, Effect.succeed(received))
          })
          return pty
        }),
        pty =>
          Effect.sync(() => {
            try {
              pty.kill()
            } catch {
              // The shell already exited.
            }
          }),
      )
      expect(yield* Deferred.await(output)).toContain(MARKER)
    }),
  )
})
