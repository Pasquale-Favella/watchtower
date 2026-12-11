import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import { Cause, Deferred, Effect, Exit, Fiber, Option, Stream } from 'effect'
import { afterEach, beforeEach, vi } from 'vitest'

import { ambientAppConfig } from './support/app-config.js'

const hooks = vi.hoisted(() => ({
  readSessionLinesStream: vi.fn(),
  sessionContent: '',
  readdir: vi.fn(),
  stat: vi.fn(),
  query: vi.fn(),
  close: vi.fn(),
}))

vi.mock('../src/infrastructure/ingestion/fs-utils.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/infrastructure/ingestion/fs-utils.js')>()
  return {
    ...actual,
    readSessionLinesStream: (...args: unknown[]) => hooks.readSessionLinesStream(...args),
  }
})

vi.mock('fs/promises', () => ({
  readdir: (...args: unknown[]) => hooks.readdir(...args),
  stat: (...args: unknown[]) => hooks.stat(...args),
}))

vi.mock('../src/infrastructure/ingestion/sqlite.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/infrastructure/ingestion/sqlite.js')>()
  return {
    ...actual,
    openDatabase: vi.fn(() => ({ query: (...args: unknown[]) => hooks.query(...args), close: () => hooks.close() })),
  }
})

import { createCopilotProvider } from '../src/infrastructure/provider-adapters/copilot.js'
import type { SessionSource } from '../src/infrastructure/provider-adapters/types.js'
import { providerParserIterator } from './fixtures/provider-effects.js'
import { describe, expect, it } from './support/effect.js'

const expectInterrupted = <A, E>(exit: Exit.Exit<A, E>) =>
  expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)

describe('Copilot scan interruption', () => {
  beforeEach(() => {
    hooks.readSessionLinesStream.mockReset()
    hooks.sessionContent = ''
    hooks.readSessionLinesStream.mockImplementation(() =>
      Stream.fromIterable(hooks.sessionContent ? hooks.sessionContent.split('\n') : []),
    )
    hooks.readdir.mockReset()
    hooks.stat.mockReset()
    hooks.query.mockReset()
    hooks.close.mockReset()
  })

  afterEach(() => vi.unstubAllEnvs())

  it.effect('releases a pending file read when the parser fiber is interrupted', () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make()
      const released = vi.fn()
      hooks.readSessionLinesStream.mockImplementation(() =>
        Stream.unwrap(
          Effect.callback<Stream.Stream<string>>(() => {
            Deferred.doneUnsafe(started, Effect.void)
            return Effect.sync(released)
          }),
        ),
      )
      const parser = createCopilotProvider().createSessionParser(jsonlSource, new Set())

      const fiber = yield* Effect.forkChild(
        Stream.runCollect(parser.parseStream().pipe(Stream.provide(NodeFileSystem.layer))),
      )
      yield* Deferred.await(started)
      expect(released).not.toHaveBeenCalled()
      yield* Fiber.interrupt(fiber)
      expectInterrupted(yield* Fiber.await(fiber))
      expect(released).toHaveBeenCalledOnce()
      expect(hooks.readSessionLinesStream).toHaveBeenCalledOnce()
    }),
  )

  it.effect('does no file or database IO when discovery is interrupted before it starts', () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        createCopilotProvider()
          .discoverSessionsEffect()
          .pipe(Effect.provide(ambientAppConfig), Effect.provide(NodeFileSystem.layer)),
      )
      yield* Fiber.interrupt(fiber)
      expectInterrupted(yield* Fiber.await(fiber))
      expect(hooks.readdir).not.toHaveBeenCalled()
      expect(hooks.stat).not.toHaveBeenCalled()
      expect(hooks.readSessionLinesStream).not.toHaveBeenCalled()
      expect(hooks.query).not.toHaveBeenCalled()
    }),
  )

  it.effect('closes a session-store database once on interruption and does not retain partial rollup coverage', () =>
    Effect.gen(function* () {
      hooks.query.mockReturnValue([
        {
          id: 1,
          session_id: 'sess-1',
          model: 'claude-sonnet-4-6',
          input_tokens: 100,
          output_tokens: 0,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          reasoning_tokens: 0,
          initiator: 'agent',
          created_at: '2026-01-01T00:00:00.000Z',
          cwd: null,
          repository: null,
        },
      ])
      const provider = createCopilotProvider()
      const storeSource = {
        path: '/copilot/session-store.db',
        project: 'copilot-cli',
        provider: 'copilot',
        sourceType: 'sessionstore',
        mtime: '2026-01-01T00:00:00.000Z',
      } as SessionSource
      const firstCall = yield* Deferred.make<undefined>()
      const fiber = yield* Effect.forkChild(
        provider
          .createSessionParser(storeSource, new Set())
          .parseStream()
          .pipe(
            Stream.provide(NodeFileSystem.layer),
            Stream.runForEach(() => Deferred.succeed(firstCall, undefined).pipe(Effect.andThen(Effect.never))),
          ),
      )

      yield* Deferred.await(firstCall)
      yield* Fiber.interrupt(fiber)
      expectInterrupted(yield* Fiber.await(fiber))
      expect(hooks.close).toHaveBeenCalledOnce()

      hooks.sessionContent =
        JSON.stringify({ type: 'session.start', data: { selectedModel: 'claude-sonnet-4-6' } }) +
        '\n' +
        JSON.stringify({
          type: 'session.shutdown',
          data: { modelMetrics: { 'claude-sonnet-4-6': { usage: { inputTokens: 100 } } } },
        })

      const rollups = yield* provider
        .createSessionParser(jsonlSource, new Set())
        .parseStream()
        .pipe(Stream.provide(NodeFileSystem.layer), Stream.runHead)
      expect(Option.getOrUndefined(rollups)?.deduplicationKey).toBe('copilot:sess-1:shutdown:claude-sonnet-4-6:1')
    }),
  )

  it('does not publish session-store coverage when closing the database fails', async () => {
    hooks.query.mockReturnValue([
      {
        id: 1,
        session_id: 'sess-1',
        model: 'claude-sonnet-4-6',
        input_tokens: 100,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        reasoning_tokens: 0,
        initiator: 'agent',
        created_at: '2026-01-01T00:00:00.000Z',
        cwd: null,
        repository: null,
      },
    ])
    hooks.close.mockImplementation(() => {
      throw new Error('close failed')
    })
    const provider = createCopilotProvider()
    const storeSource = {
      path: '/copilot/session-store.db',
      project: 'copilot-cli',
      provider: 'copilot',
      sourceType: 'sessionstore',
      mtime: '2026-01-01T00:00:00.000Z',
    } as SessionSource
    const store = providerParserIterator(provider.createSessionParser(storeSource, new Set()))

    expect((await store.next()).done).toBe(false)
    await expect(store.next()).rejects.toThrow('close failed')
    expect(hooks.close).toHaveBeenCalledOnce()

    hooks.sessionContent =
      JSON.stringify({ type: 'session.start', data: { selectedModel: 'claude-sonnet-4-6' } }) +
      '\n' +
      JSON.stringify({
        type: 'session.shutdown',
        data: { modelMetrics: { 'claude-sonnet-4-6': { usage: { inputTokens: 100 } } } },
      })

    const rollups = providerParserIterator(provider.createSessionParser(jsonlSource, new Set()))
    expect((await rollups.next()).value?.deduplicationKey).toBe('copilot:sess-1:shutdown:claude-sonnet-4-6:1')
    await rollups.return(undefined)
  })
})

const jsonlSource = {
  path: '/copilot/session-state/sess-1/events.jsonl',
  project: 'copilot',
  provider: 'copilot',
  sourceType: 'jsonl',
  sessionKind: 'cli',
} as SessionSource
