import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { layer as nodeServices } from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import { afterEach, beforeEach } from 'vitest'

import { connectMachine } from '../src/machines/machine-connection.js'

const GREETING = `echo '{"_tag":"WatchtowerBridge","appVersion":"1.0.0"}'`
const originalPath = process.env.PATH
let directory: string

/** Stands in for `ssh`: runs `body` instead of signing in. */
const sshRuns = (body: string): void => {
  const file = join(directory, 'ssh')
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
}

describe('a connection to another machine (ADR 0068)', () => {
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'watchtower-ssh-'))
    process.env.PATH = `${directory}:${originalPath ?? ''}`
  })
  afterEach(() => {
    process.env.PATH = originalPath
    rmSync(directory, { recursive: true, force: true })
  })

  it.live.skipIf(process.platform === 'win32')('names the problem on the other side', () =>
    Effect.gen(function* () {
      const problems = {
        'exit 255': 'unreachable',
        'exit 127': 'not-installed',
        'exit 4': 'not-running',
        'exit 1': 'different-version',
        'echo "Welcome to Ubuntu"; cat': 'different-version',
        [`echo '{"_tag":"WatchtowerBridge","appVersion":"0.9.0"}'; cat`]: 'different-version',
      }
      for (const [script, problem] of Object.entries(problems)) {
        sshRuns(script)
        const error = yield* Effect.flip(Effect.scoped(connectMachine('workstation', '1.0.0')))
        expect(error.problem, script).toBe(problem)
      }
    }).pipe(Effect.provide(nodeServices)),
  )

  it.live.skipIf(process.platform === 'win32')('carries frames both ways and reports the end', () =>
    Effect.gen(function* () {
      sshRuns(`${GREETING}\nread line\necho "$line back"`)
      const port = yield* connectMachine('workstation', '1.0.0')
      const received = yield* Deferred.make<unknown>()
      const closed = yield* Deferred.make<boolean>()
      yield* port.subscribeClose(() => Deferred.doneUnsafe(closed, Effect.succeed(true)))
      yield* port.subscribe(
        () => undefined,
        frame => Effect.asVoid(Deferred.succeed(received, frame)),
      )
      yield* port.send('ping')
      expect(yield* Deferred.await(received)).toBe('ping back')
      expect(yield* Deferred.await(closed)).toBe(true)
    }).pipe(Effect.scoped, Effect.provide(nodeServices)),
  )

  it.live.skipIf(process.platform === 'win32')('hangs up on a line that never ends', () =>
    Effect.gen(function* () {
      sshRuns(`${GREETING}\nexec tr '\\0' a < /dev/zero`)
      const port = yield* connectMachine('workstation', '1.0.0')
      const closed = yield* Deferred.make<boolean>()
      yield* port.subscribeClose(() => Deferred.doneUnsafe(closed, Effect.succeed(true)))
      expect(yield* Deferred.await(closed)).toBe(true)
    }).pipe(Effect.scoped, Effect.provide(nodeServices)),
  )
})
