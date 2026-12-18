import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as Cause from 'effect/Cause'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Stream from 'effect/Stream'
import { afterEach, beforeEach, vi } from 'vitest'

const state = vi.hoisted(() => ({
  calls: [] as Array<{ command: string; args: string[] }>,
  execTimeouts: [] as number[],
  requests: [] as Array<{
    path: string
    headers: Record<string, string>
    body: string
    timeout: number
    destroy: ReturnType<typeof vi.fn>
  }>,
  hangNextRequest: false,
  holdProbeBody: false,
  hangNextExec: false,
  invalidJsonCountdown: 0,
  processKill: vi.fn(),
  agentOptions: [] as Array<{ rejectUnauthorized: boolean }>,
  oversizedCountdown: 0,
  /** Called on each execFile and HTTPS request, so a test waits for the call instead of polling for it. */
  onExec: undefined as (() => void) | undefined,
  onRequest: undefined as (() => void) | undefined,
}))

vi.mock('child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execFile: (
      command: string,
      args: string[],
      _options: unknown,
      callback: (error: Error | null, stdout: string) => void,
    ) => {
      state.calls.push({ command, args })
      state.execTimeouts.push((_options as { timeout: number }).timeout)
      state.onExec?.()
      if (state.hangNextExec) {
        state.hangNextExec = false
        const handlers = new Map<string, () => void>()
        const child = {
          once: (event: string, listener: () => void) => {
            handlers.set(event, listener)
            return child
          },
          kill: state.processKill.mockImplementation(() => queueMicrotask(() => handlers.get('close')?.())),
        }
        return child as unknown as ReturnType<typeof actual.execFile>
      }
      const script = args.at(-1) ?? ''
      const candidate =
        'language_server_antigravity --https_server_port 0 --csrf_token effecttoken1234567890 --app_data_dir antigravity-cli'
      let stdout: string
      if (command === 'powershell.exe') {
        stdout = script.includes('Get-CimInstance') ? `${JSON.stringify({ PID: 112, Cmd: candidate })}\n` : '43124\n'
      } else if (args.includes('-eo') && args.includes('pid=,args=')) {
        stdout = `112 ${candidate}\n`
      } else if (args[0] === '-a') {
        stdout =
          'COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\nlanguage_server 112 user 10u IPv4 0t0 TCP 127.0.0.1:43124 (LISTEN)\n'
      } else {
        stdout = `${candidate}\n`
      }
      callback(null, stdout)
      return {} as ReturnType<typeof actual.execFile>
    },
  }
})

vi.mock('https', async importOriginal => {
  const actual = await importOriginal<typeof import('node:https')>()
  class Emitter {
    private readonly handlers = new Map<string, Array<(value?: Buffer) => void>>()
    destroyed = false

    on(event: string, handler: (value?: Buffer) => void): this {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler])
      return this
    }

    once(event: string, handler: (value?: Buffer) => void): this {
      const onceHandler = (value?: Buffer): void => {
        this.handlers.set(
          event,
          (this.handlers.get(event) ?? []).filter(item => item !== onceHandler),
        )
        handler(value)
      }
      return this.on(event, onceHandler)
    }

    emit(event: string, value?: Buffer): void {
      for (const handler of this.handlers.get(event) ?? []) handler(value)
    }

    destroy(): void {
      this.destroyed = true
      queueMicrotask(() => this.emit('close'))
    }
  }
  const request = (
    options: { path: string; headers: Record<string, string>; timeout: number },
    onResponse: (response: Emitter & { statusCode: number; resume: () => void }) => void,
  ) => {
    const req = new Emitter() as Emitter & { write: (data: string) => void; end: () => void }
    let body = ''
    const recorded = {
      path: options.path,
      headers: options.headers,
      body: '',
      timeout: options.timeout,
      destroy: vi.fn(),
    }
    req.destroy = recorded.destroy.mockImplementation(() => Emitter.prototype.destroy.call(req))
    state.requests.push(recorded)
    state.onRequest?.()
    req.write = data => {
      body += data
      recorded.body = body
    }
    req.end = () => {
      if (state.hangNextRequest) {
        state.hangNextRequest = false
        return
      }
      const response = Object.assign(new Emitter(), { statusCode: 200, resume: () => undefined })
      onResponse(response)
      if (state.holdProbeBody && state.requests.length === 1) return
      queueMicrotask(() => {
        const content = options.path.endsWith('GetAvailableModels')
          ? { models: { 'gemini-3-pro': { model: 'gemini-3-pro', displayName: 'Gemini 3 Pro' } } }
          : { generatorMetadata: [] }
        const availableModels = options.path.endsWith('GetAvailableModels')
        const invalidJson = availableModels && --state.invalidJsonCountdown === 0
        const oversized = availableModels && --state.oversizedCountdown === 0
        const payload = oversized
          ? Buffer.alloc(16 * 1024 * 1024 + 1)
          : Buffer.from(invalidJson ? '{' : JSON.stringify(content))
        response.emit('data', payload)
        response.emit('end')
        req.emit('close')
      })
    }
    return req
  }
  function Agent(options: { rejectUnauthorized: boolean }): Record<string, never> {
    state.agentOptions.push(options)
    return {}
  }
  return { ...actual, request, Agent, default: { ...actual, request, Agent } } as unknown as typeof actual
})

import type { SessionSource } from '../src/infrastructure/provider-adapters/types.js'
import { providerParserIterator } from './fixtures/provider-effects.js'
import { appConfigWithPaths, withAppPaths } from './support/app-config.js'
import { describe, expect, it } from './support/effect.js'

let createAntigravityProvider: typeof import('../src/infrastructure/provider-adapters/antigravity.js').createAntigravityProvider
let extractAntigravityModelMap: typeof import('../src/infrastructure/provider-adapters/antigravity.js').extractAntigravityModelMap

/** Forks the pull of the first parsed call; interrupting the fiber stops the scan. */
function forkFirstParsedCall(parser: Parameters<typeof providerParserIterator>[0]) {
  return Effect.forkChild(
    Stream.runHead(
      parser
        .parseStream()
        .pipe(Stream.provide(NodeFileSystem.layer), Stream.provide(appConfigWithPaths({ cacheDir: cacheDir() }))),
    ),
  )
}

/** Interrupts the scan fiber (which settles any in-flight native work) and asserts it ended interrupted. */
const interruptScan = <A, E>(fiber: Fiber.Fiber<A, E>) =>
  Effect.gen(function* () {
    yield* Fiber.interrupt(fiber)
    const exit = yield* Fiber.await(fiber)
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)
  })

let root = ''
/** This case's cache dir, handed to the provider as `AppConfig.paths.cacheDir`. */
const cacheDir = (): string => join(root, 'cache')

const source = (): SessionSource => ({
  path: join(root, '.gemini', 'antigravity-cli', 'conversations', 'rpc-effect.pb'),
  project: 'antigravity-cli',
  provider: 'antigravity',
})

beforeEach(async () => {
  vi.resetModules()
  root = mkdtempSync(join(tmpdir(), 'watchtower-antigravity-rpc-effect-'))
  ;({ createAntigravityProvider, extractAntigravityModelMap } =
    await import('../src/infrastructure/provider-adapters/antigravity.js'))
  const file = source().path
  mkdirSync(join(root, '.gemini', 'antigravity-cli', 'conversations'), { recursive: true })
  writeFileSync(file, new Uint8Array())
  state.calls.length = 0
  state.execTimeouts.length = 0
  state.requests.length = 0
  state.hangNextRequest = false
  state.holdProbeBody = false
  state.hangNextExec = false
  state.invalidJsonCountdown = 0
  state.processKill.mockClear()
  state.agentOptions.length = 0
  state.oversizedCountdown = 0
  state.onExec = undefined
  state.onRequest = undefined
})

afterEach(() => {
  if (root) {
    const target = resolve(root)
    const prefix = 'watchtower-antigravity-rpc-effect-'
    if (
      dirname(target) !== resolve(tmpdir()) ||
      !basename(target).startsWith(prefix) ||
      basename(target).length <= prefix.length
    ) {
      throw new Error(`Refusing to remove unexpected Antigravity fixture: ${target}`)
    }
    rmSync(target, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

describe('Antigravity RPC Effects', () => {
  it('keeps valid model entries when an unused fallback entry is malformed', () => {
    expect(
      extractAntigravityModelMap({
        models: {
          'gemini-3-pro': { model: 'gemini-3-pro', displayName: 'Gemini 3 Pro' },
          unused: null,
        },
      }),
    ).toEqual({ 'gemini-3-pro': 'gemini-3-pro' })
  })

  it.effect('kills and settles process inspection when the parser fiber is interrupted', () =>
    Effect.gen(function* () {
      const ideSource: SessionSource = {
        ...source(),
        path: join(root, '.gemini', 'antigravity-ide', 'conversations', 'rpc-effect-ide.pb'),
      }
      mkdirSync(join(root, '.gemini', 'antigravity-ide', 'conversations'), { recursive: true })
      writeFileSync(ideSource.path, new Uint8Array())
      state.hangNextExec = true
      const execStarted = yield* Deferred.make()
      state.onExec = () => Deferred.doneUnsafe(execStarted, Effect.void)
      const fiber = yield* forkFirstParsedCall(createAntigravityProvider().createSessionParser(ideSource, new Set()))
      yield* Deferred.await(execStarted)
      yield* interruptScan(fiber)
      expect(state.processKill).toHaveBeenCalledTimes(1)
    }).pipe(withAppPaths({ cacheDir: cacheDir() })),
  )

  it('resolves ephemeral ports after process inspection and applies the local RPC protocol', async () => {
    const pending = providerParserIterator(
      createAntigravityProvider().createSessionParser(source(), new Set()),
      appConfigWithPaths({ cacheDir: cacheDir() }),
    ).next()
    await pending

    expect(state.calls.map(call => call.command)).toEqual(
      process.platform === 'win32' ? ['powershell.exe', 'powershell.exe', 'powershell.exe'] : ['ps', 'ps', 'lsof'],
    )
    expect(state.execTimeouts).toEqual(process.platform === 'win32' ? [5000, 5000, 5000] : [3000, 3000, 3000])
    expect(state.requests.map(request => request.path)).toEqual([
      ...(process.platform === 'win32' ? ['/exa.language_server_pb.LanguageServerService/GetAvailableModels'] : []),
      '/exa.language_server_pb.LanguageServerService/GetAvailableModels',
      '/exa.language_server_pb.LanguageServerService/GetCascadeTrajectoryGeneratorMetadata',
    ])
    expect(state.requests[0]?.headers).toMatchObject({
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'X-Codeium-Csrf-Token': 'effecttoken1234567890',
    })
    expect(state.agentOptions).toEqual([{ rejectUnauthorized: false }])
    expect(state.requests.map(request => request.timeout)).toEqual(
      process.platform === 'win32' ? [1000, 5000, 5000] : [5000, 5000],
    )
    expect(state.requests[0]?.body).toBe('{}')
    expect(JSON.parse(state.requests.at(-1)?.body ?? '{}')).toEqual({ cascadeId: 'rpc-effect' })
  })

  it.skipIf(process.platform !== 'win32')(
    'accepts probe headers without waiting for or reading the unused response body',
    async () => {
      state.holdProbeBody = true
      await providerParserIterator(
        createAntigravityProvider().createSessionParser(source(), new Set()),
        appConfigWithPaths({ cacheDir: cacheDir() }),
      ).next()
      expect(state.requests).toHaveLength(3)
      expect(state.requests[0]?.destroy).toHaveBeenCalledTimes(1)
    },
  )

  it.effect('destroys and settles an in-flight HTTPS request when the parser fiber is interrupted', () =>
    Effect.gen(function* () {
      state.hangNextRequest = true
      const requested = yield* Deferred.make()
      state.onRequest = () => Deferred.doneUnsafe(requested, Effect.void)
      const fiber = yield* forkFirstParsedCall(createAntigravityProvider().createSessionParser(source(), new Set()))
      yield* Deferred.await(requested)
      yield* interruptScan(fiber)
      expect(state.requests[0]?.destroy).toHaveBeenCalledTimes(1)
    }).pipe(withAppPaths({ cacheDir: cacheDir() })),
  )

  it('falls back from an invalid model-map RPC response and continues to metadata', async () => {
    state.invalidJsonCountdown = process.platform === 'win32' ? 2 : 1
    await providerParserIterator(
      createAntigravityProvider().createSessionParser(source(), new Set()),
      appConfigWithPaths({ cacheDir: cacheDir() }),
    ).next()
    expect(state.requests.map(request => request.path.endsWith('GetCascadeTrajectoryGeneratorMetadata'))).toEqual(
      process.platform === 'win32' ? [false, false, true] : [false, true],
    )
  })

  it('closes an oversized model-map response and continues with the empty fallback map', async () => {
    state.oversizedCountdown = process.platform === 'win32' ? 2 : 1
    await providerParserIterator(
      createAntigravityProvider().createSessionParser(source(), new Set()),
      appConfigWithPaths({ cacheDir: cacheDir() }),
    ).next()
    expect(state.requests[process.platform === 'win32' ? 1 : 0]?.destroy).toHaveBeenCalledTimes(1)
    expect(state.requests.at(-1)?.path.endsWith('GetCascadeTrajectoryGeneratorMetadata')).toBe(true)
  })
})
