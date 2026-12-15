import { EventEmitter } from 'node:events'
import { Readable, Writable } from 'node:stream'

import type { InitializeResponse } from '@agentclientprotocol/sdk'
import * as Clock from 'effect/Clock'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as TestClock from 'effect/testing/TestClock'

import type { HarnessInfo } from '../src/infrastructure/agent-harnesses/detect.js'
import { initializeProbe, type ProbeChild } from '../src/infrastructure/agent-harnesses/probe.js'
import { describe, expect, it, observeSleeps } from './support/effect.js'

class FakeChild extends EventEmitter implements ProbeChild {
  stdin = new Writable({ write: (_chunk, _encoding, callback) => callback() })
  stdout = Readable.from([])
  stderr = Readable.from([])

  kill(): boolean {
    return true
  }
}

const claude: HarnessInfo = {
  instanceId: 'claude',
  name: 'claude',
  kind: 'claude',
  displayName: 'Claude Code',
  bin: 'C:\\bin\\claude-agent-acp.exe',
  scrubEnv: [],
}

const initialized: InitializeResponse = { protocolVersion: 1, agentInfo: { name: 'test-agent', version: '1.2.3' } }

const TEARDOWN_MS = 2_000

describe('harness probe teardown', () => {
  it.effect('kills the ACP child and the auth-status child side by side, each bounded by the teardown deadline', () =>
    observeSleeps(sleeps =>
      Effect.gen(function* () {
        const authRunning = yield* Deferred.make<undefined>()
        const acpKillStarted = yield* Deferred.make<undefined>()
        const authKillStarted = yield* Deferred.make<undefined>()
        // Both kills hang, as a `taskkill` that never returns would.
        const probe = initializeProbe(
          claude,
          {
            spawn: () => new FakeChild(),
            connectionFactory: () => ({ initialize: async () => initialized }),
            kill: () => {
              Deferred.doneUnsafe(acpKillStarted, Effect.succeed(undefined))
              return new Promise<void>(() => {})
            },
            platform: 'win32',
            timeoutMs: 60_000,
            teardownTimeoutMs: TEARDOWN_MS,
          },
          () =>
            Effect.scoped(
              Effect.acquireRelease(Deferred.succeed(authRunning, undefined), () =>
                Deferred.succeed(authKillStarted, undefined).pipe(Effect.andThen(Effect.never)),
              ).pipe(Effect.andThen(Effect.never)),
            ),
        )
        const probing = yield* Effect.forkChild(probe)
        yield* Deferred.await(authRunning)

        const started = yield* Clock.currentTimeMillis
        const stopping = yield* Effect.forkChild(Fiber.interrupt(probing))
        // Both kills start before any time passes: neither waits for the other.
        yield* Deferred.await(acpKillStarted)
        yield* Deferred.await(authKillStarted)
        yield* sleeps.awaitSleep(TEARDOWN_MS)
        yield* sleeps.awaitSleep(TEARDOWN_MS)
        expect(stopping.pollUnsafe()).toBeUndefined()

        // One teardown deadline ends both waits: run one after another they would need two.
        yield* TestClock.adjust(TEARDOWN_MS)
        yield* Fiber.join(stopping)
        expect((yield* Clock.currentTimeMillis) - started).toBe(TEARDOWN_MS)
      }),
    ),
  )

  it.effect('reports the teardown as unconfirmed when the ACP kill overruns its deadline', () =>
    observeSleeps(sleeps =>
      Effect.gen(function* () {
        const probing = yield* Effect.forkChild(
          Effect.flip(
            initializeProbe(
              { ...claude, kind: 'codex', instanceId: 'codex', name: 'codex', displayName: 'Codex' },
              {
                spawn: () => new FakeChild(),
                connectionFactory: () => ({ initialize: async () => initialized }),
                kill: () => new Promise<void>(() => {}),
                platform: 'win32',
                timeoutMs: 60_000,
                teardownTimeoutMs: TEARDOWN_MS,
              },
            ),
          ),
        )
        yield* sleeps.awaitSleep(TEARDOWN_MS)
        yield* TestClock.adjust(TEARDOWN_MS - 1)
        expect(probing.pollUnsafe()).toBeUndefined()
        yield* TestClock.adjust(1)
        const failure = yield* Fiber.join(probing)
        expect(failure.reason).toBe('teardown')
      }),
    ),
  )
})
