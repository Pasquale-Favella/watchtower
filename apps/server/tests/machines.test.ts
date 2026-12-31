import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { layer as nodeServices } from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import type { RpcMessagePort } from '@watchtower/shared/rpc/port-protocol'
import type { Machine } from '@watchtower/shared/schemas/machines'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import { afterEach, beforeEach } from 'vitest'

import { relay } from '../src/machines/machine-relay.js'
import { Machines, MachinesLive } from '../src/machines/machines.js'

const originalPath = process.env.PATH
let directory: string

/** Stands in for `ssh`: runs `body` instead of signing in. */
const sshRuns = (body: string): void => {
  const file = join(directory, 'ssh')
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
}
const machinesFile = () => join(directory, 'machines.json')
const machinesLayer = Layer.unwrap(Effect.sync(() => MachinesLive({ file: machinesFile(), appVersion: '1.0.0' }))).pipe(
  Layer.provide(nodeServices),
)
const until = (matches: (list: readonly Machine[]) => boolean) =>
  Effect.flatMap(Machines, machines => machines.changes.pipe(Stream.filter(matches), Stream.runHead))
const hasProblem = (problem: string) => (list: readonly Machine[]) =>
  list[0]?.state._tag === 'Unavailable' && list[0].state.problem === problem

describe('the machines this computer knows (ADR 0068)', () => {
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'watchtower-machines-'))
    process.env.PATH = `${directory}:${originalPath ?? ''}`
  })
  afterEach(() => {
    process.env.PATH = originalPath
    rmSync(directory, { recursive: true, force: true })
  })

  it.live.skipIf(process.platform === 'win32')('tries again at once when asked, and forgets a removed machine', () =>
    Effect.gen(function* () {
      const machines = yield* Machines
      sshRuns('exit 4')
      yield* machines.add('nas')
      yield* until(hasProblem('not-running'))
      expect(JSON.parse(readFileSync(machinesFile(), 'utf8'))).toEqual({ version: 1, hosts: ['nas'] })

      sshRuns('exit 127')
      yield* machines.retry('nas')
      yield* until(hasProblem('not-installed'))

      yield* machines.remove('nas')
      yield* machines.retry('nas')
      yield* until(list => list.length === 0)
      expect(JSON.parse(readFileSync(machinesFile(), 'utf8'))).toEqual({ version: 1, hosts: [] })
      expect((yield* Effect.flip(Effect.scoped(machines.open('nas')))).problem).toBe('unreachable')
    }).pipe(Effect.provide(machinesLayer)),
  )

  it.live('closes both sides of a relay when either one closes', () =>
    Effect.gen(function* () {
      for (const side of [0, 1]) {
        const closed: number[] = []
        const hangUps: Array<() => void> = []
        const port = (index: number): RpcMessagePort => ({
          send: () => Effect.void,
          subscribe: () => Effect.succeed(() => undefined),
          subscribeClose: onClose =>
            Effect.sync(() => {
              hangUps[index] = onClose
              return () => undefined
            }),
          close: () => Effect.sync(() => closed.push(index)),
        })
        const running = yield* Effect.forkChild(relay(port(0), port(1)), { startImmediately: true })
        hangUps[side]?.()
        yield* Fiber.join(running)
        expect(closed).toEqual([0, 1])
      }
    }),
  )
})
