import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { NodePlatformLive } from '@watchtower/infrastructure/platform/platform-live'
import { HostCapabilityRpcGroup, type ServerBootstrap } from '@watchtower/shared/rpc/host'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Stream from 'effect/Stream'

import { launchServer, serverLostCode } from '../src/platform/electron/main/server/server-process.js'
import { ServerSupervisor, ServerSupervisorLive } from '../src/platform/electron/main/server/server-supervisor.js'

type Mode = 'serves' | 'silent' | 'exits' | 'locked' | 'crashes-once' | 'ignores-stdin'

const launchOptions = (mode: Mode, dataDir = tmpdir()) => ({
  entry: join(import.meta.dirname, 'fixtures', 'fake-server.cjs'),
  execPath: process.execPath,
  bootstrap: {
    version: 1,
    dataDir,
    appPath: dataDir,
    appVersion: mode,
    documentsDir: dataDir,
    downloadsDir: dataDir,
    isPackaged: false,
    tokens: { app: 'app', panel: 'panel', beacon: 'beacon', host: 'host' },
  } satisfies ServerBootstrap,
})

const temporaryDirectory = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), 'watchtower-supervisor-'))),
  path => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
)

/** No test calls a capability. */
const capabilities = HostCapabilityRpcGroup.toLayer({
  'host:secret:available': () => Effect.succeed(false),
  'host:secret:encrypt': () => Effect.die('unused'),
  'host:secret:decrypt': () => Effect.die('unused'),
  'host:dialog:open': () => Effect.succeed(null),
  'host:dialog:save': () => Effect.succeed(null),
  'host:reveal': () => Effect.void,
  'host:open-path': () => Effect.succeed(''),
  'host:open-external': () => Effect.void,
  'host:design:capture': () => Effect.succeed(''),
  'host:browser:session': () => Stream.never,
})

describe('the server process (ADR 0060)', () => {
  it.live('hands over the bootstrap, reads the port and stops with the end of stdin', () =>
    Effect.gen(function* () {
      const server = yield* launchServer(launchOptions('serves'))
      expect(server.port).toBeGreaterThan(0)
      yield* server.stop(Duration.seconds(10))
      expect(yield* server.exited).toEqual({ code: 0, signal: undefined, fatal: undefined })
    }).pipe(Effect.scoped, Effect.provide(NodePlatformLive)),
  )

  it.live('kills a server that outlives its stop budget', () =>
    Effect.gen(function* () {
      const server = yield* launchServer(launchOptions('ignores-stdin'))
      yield* server.stop(Duration.millis(50))
      expect(serverLostCode(yield* server.exited)).toMatch(
        process.platform === 'win32' ? /^exit-1$/ : /^SIG(TERM|KILL)$/,
      )
    }).pipe(Effect.scoped, Effect.provide(NodePlatformLive)),
  )

  it.live('names why a server did not start', () =>
    Effect.gen(function* () {
      const failure = (mode: Mode) =>
        Effect.flip(Effect.scoped(launchServer({ ...launchOptions(mode), startTimeout: '3 seconds' })))
      expect(yield* failure('locked')).toMatchObject({ code: 'fatal', fatal: 'data-dir-locked' })
      expect(yield* failure('exits')).toMatchObject({ code: 'exited' })
      expect(yield* failure('silent')).toMatchObject({ code: 'start-timeout' })
    }).pipe(Effect.provide(NodePlatformLive)),
  )
})

describe('serverLostCode', () => {
  it.each([
    [undefined, 'connection-closed'],
    [{ code: 3, signal: undefined, fatal: undefined }, 'exit-3'],
    [{ code: undefined, signal: 'SIGSEGV', fatal: undefined }, 'SIGSEGV'],
    [{ code: 1, signal: undefined, fatal: 'boot-failed' as const }, 'boot-failed'],
  ])('logs %j as %s', (exit, code) => {
    expect(serverLostCode(exit)).toBe(code)
  })
})

describe('ServerSupervisor (ADR 0060)', () => {
  it.live('replaces a crashed server and serves the new port', () =>
    Effect.gen(function* () {
      const dataDir = yield* temporaryDirectory
      yield* Effect.gen(function* () {
        const server = yield* ServerSupervisor
        const ports = yield* server.generations.pipe(
          Stream.map(generation => generation.port),
          Stream.take(2),
          Stream.runCollect,
        )
        expect(ports).toHaveLength(2)
        expect(Option.map(yield* server.current, serving => serving.port)).toEqual(Option.some(ports[1]))
      }).pipe(
        Effect.provide(
          ServerSupervisorLive({
            launch: launchOptions('crashes-once', dataDir),
            hostToken: 'host',
            capabilities,
            stopBudget: '1 second',
          }).pipe(Layer.provide(NodePlatformLive)),
        ),
      )
    }).pipe(Effect.scoped),
  )

  it.live('fails to build when the first server cannot start', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        Effect.scoped(
          Layer.build(
            ServerSupervisorLive({
              launch: launchOptions('locked'),
              hostToken: 'host',
              capabilities,
              stopBudget: '1 second',
            }).pipe(Layer.provide(NodePlatformLive)),
          ),
        ),
      )
      expect(error).toMatchObject({ code: 'fatal', fatal: 'data-dir-locked' })
    }),
  )
})
