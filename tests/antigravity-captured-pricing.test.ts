import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import { Effect, FileSystem, Stream } from 'effect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hooks = vi.hoisted(() => ({
  homeDir: '',
  pauseNextRead: false,
  pauseSuffix: 'antigravity-statusline.jsonl',
  pauseNextRpc: false,
  onReadStarted: undefined as (() => void) | undefined,
  releaseRead: undefined as (() => void) | undefined,
  openedDatabase: vi.fn(),
  closedDatabase: vi.fn(),
}))

vi.mock('../src/infrastructure/ingestion/sqlite.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/infrastructure/ingestion/sqlite.js')>()
  return {
    ...actual,
    openDatabase: (path: string) => {
      const db = actual.openDatabase(path)
      hooks.openedDatabase(path)
      return {
        ...db,
        close: () => {
          db.close()
          hooks.closedDatabase(path)
        },
      }
    },
  }
})

vi.mock('os', async importOriginal => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => hooks.homeDir || actual.homedir() }
})

vi.mock('child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execFile: (...args: unknown[]) => {
      const callback = args.at(-1) as (error: Error | null, stdout: string) => void
      callback(
        null,
        'language_server_antigravity --https_server_port 43123 --csrf_token capturedpricingtoken123 --app_data_dir antigravity-cli',
      )
      return {} as ReturnType<typeof actual.execFile>
    },
  }
})

vi.mock('https', async importOriginal => {
  const actual = await importOriginal<typeof import('node:https')>()
  const request = (
    options: { path: string },
    onResponse: (response: {
      statusCode: number
      on: (event: string, listener: (chunk?: Buffer) => void) => unknown
      resume: () => void
      destroy: () => void
      destroyed: boolean
    }) => void,
  ) => {
    let body = ''
    class TestEmitter {
      private readonly listeners = new Map<string, Array<(value?: Buffer) => void>>()

      destroyed = false

      on(event: string, listener: (value?: Buffer) => void): this {
        this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener])
        return this
      }

      once(event: string, listener: (value?: Buffer) => void): this {
        const wrapped = (value?: Buffer): void => {
          this.listeners.set(
            event,
            (this.listeners.get(event) ?? []).filter(existing => existing !== wrapped),
          )
          listener(value)
        }
        return this.on(event, wrapped)
      }

      emit(event: string, value?: Buffer): void {
        for (const listener of this.listeners.get(event) ?? []) listener(value)
      }

      destroy(): void {
        this.destroyed = true
        queueMicrotask(() => this.emit('close'))
      }
    }

    class TestRequest extends TestEmitter {
      write(value: string): void {
        body += value
      }

      end(): void {
        class TestResponse extends TestEmitter {
          statusCode = 200

          resume(): void {}
        }
        const response = new TestResponse()
        onResponse(response)
        const reply = (): void => {
          const payload = options.path.endsWith('GetAvailableModels')
            ? { models: { [MODEL]: { model: MODEL, displayName: MODEL } } }
            : {
                generatorMetadata: [
                  {
                    chatModel: {
                      model: MODEL,
                      usage: {
                        model: MODEL,
                        inputTokens: '10',
                        outputTokens: '5',
                        responseOutputTokens: '5',
                        apiProvider: 'fixture',
                        responseId: JSON.parse(body).cascadeId,
                      },
                      chatStartMetadata: { createdAt: '2026-10-01T00:00:00.000Z' },
                    },
                  },
                ],
              }
          response.emit('data', Buffer.from(JSON.stringify(payload)))
          response.emit('end')
          this.emit('close')
        }
        if (hooks.pauseNextRpc && options.path.endsWith('GetAvailableModels')) {
          hooks.pauseNextRpc = false
          hooks.onReadStarted?.()
          hooks.releaseRead = reply
        } else {
          queueMicrotask(reply)
        }
      }
    }
    return new TestRequest()
  }
  function TestAgent(): Record<string, never> {
    return {}
  }
  return { ...actual, request, Agent: TestAgent, default: { Agent: TestAgent, request } } as unknown as typeof actual
})

vi.mock('../src/infrastructure/ingestion/fs-utils.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/infrastructure/ingestion/fs-utils.js')>()
  return {
    ...actual,
    readSessionLinesStream: (
      path: string,
      shouldSkipHead?: (head: string) => boolean,
      options?: { maxBytes?: number; signal?: AbortSignal },
    ) => {
      if (!hooks.pauseNextRead || !String(path).endsWith(hooks.pauseSuffix)) {
        return actual.readSessionLinesStream(path, shouldSkipHead, options)
      }
      hooks.pauseNextRead = false
      return Stream.unwrap(
        Effect.promise(
          () =>
            new Promise<ReturnType<typeof actual.readSessionLinesStream>>(resolve => {
              hooks.releaseRead = () => {
                resolve(actual.readSessionLinesStream(path, shouldSkipHead, options))
              }
              hooks.onReadStarted?.()
            }),
        ),
      )
    },
  }
})

import type { AppConfig } from '../src/infrastructure/config/app-config.js'
import {
  captureScanPricing,
  setLocalModelSavings,
  setModelAliases,
  setPriceOverrides,
} from '../src/infrastructure/pricing/models.js'
import {
  createAntigravityProvider,
  flushAntigravityCacheEffect,
} from '../src/infrastructure/provider-adapters/antigravity.js'
import type { ParsedProviderCall, SessionParser, SessionSource } from '../src/infrastructure/provider-adapters/types.js'
import { providerParserIterator } from './fixtures/provider-effects.js'
import { appConfigWithPaths, withAppPaths } from './support/app-config.js'

const MODEL = 'antigravity-captured-pricing-model'

let root = ''

/** The cache dir is the fixture root, which is also the mocked home. */
const rootConfig = () => appConfigWithPaths({ cacheDir: root })

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'watchtower-antigravity-captured-pricing-'))
  hooks.homeDir = root
  hooks.pauseNextRead = false
  hooks.pauseSuffix = 'antigravity-statusline.jsonl'
  hooks.pauseNextRpc = false
  hooks.onReadStarted = undefined
  hooks.releaseRead = undefined
  hooks.openedDatabase.mockClear()
  hooks.closedDatabase.mockClear()
  setModelAliases({})
  setLocalModelSavings({})
  setPriceOverrides({ [MODEL]: { input: 1, output: 2, cacheCreation: 3, cacheRead: 4 } })
})

afterEach(async () => {
  await Effect.runPromise(
    flushAntigravityCacheEffect().pipe(withAppPaths({ cacheDir: root }), Effect.provide(NodeFileSystem.layer)),
  )
  setPriceOverrides({})
  setModelAliases({})
  setLocalModelSavings({})
  hooks.homeDir = ''
  rmSync(root, { recursive: true, force: true })
})

function writeStatusLine(): string {
  const path = join(root, 'antigravity-statusline.jsonl')
  writeFileSync(
    path,
    JSON.stringify({
      at: '2026-10-01T00:00:00.000Z',
      conversationId: 'captured-pricing-conversation',
      model: MODEL,
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        cacheCreationInputTokens: 3,
        cacheReadInputTokens: 2,
      },
    }),
  )
  return path
}

function source(path: string): SessionSource {
  return { path, project: 'antigravity-cli', provider: 'antigravity' }
}

function encodeVarint(value: number): number[] {
  const bytes: number[] = []
  let remaining = value
  while (remaining > 0x7f) {
    bytes.push((remaining & 0x7f) | 0x80)
    remaining >>>= 7
  }
  bytes.push(remaining)
  return bytes
}

function varintField(number: number, value: number): number[] {
  return [...encodeVarint(number * 8), ...encodeVarint(value)]
}

function bytesField(number: number, value: Uint8Array): number[] {
  return [...encodeVarint(number * 8 + 2), ...encodeVarint(value.length), ...value]
}

function createSqliteGenMetadata(): string {
  const usage = [
    ...varintField(2, 10),
    ...varintField(3, 5),
    ...varintField(9, 5),
    ...bytesField(11, new TextEncoder().encode('sqlite-response')),
  ]
  const chat = [
    ...bytesField(4, Uint8Array.from(usage)),
    ...bytesField(19, new TextEncoder().encode(MODEL)),
    ...bytesField(21, new TextEncoder().encode(MODEL)),
  ]
  const metadata = Uint8Array.from(bytesField(1, Uint8Array.from(chat)))
  const path = join(root, 'antigravity-cache-fixture.db')
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE gen_metadata (idx INTEGER, data BLOB)')
  db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(1, metadata)
  db.close()
  return path
}

async function collect(parser: AsyncGenerator<ParsedProviderCall>): Promise<ParsedProviderCall[]> {
  const calls: ParsedProviderCall[] = []
  for await (const call of parser) calls.push(call)
  return calls
}

function parserIteratorWithPausedCacheRead(
  parser: SessionParser<FileSystem.FileSystem | AppConfig>,
): AsyncGenerator<ParsedProviderCall> {
  return (async function* () {
    const fs = await Effect.runPromise(Effect.provide(FileSystem.FileSystem, NodeFileSystem.layer))
    const hookedFs: FileSystem.FileSystem = {
      ...fs,
      readFileString: (path, encoding) => {
        if (!hooks.pauseNextRead || !path.endsWith(hooks.pauseSuffix)) return fs.readFileString(path, encoding)
        hooks.pauseNextRead = false
        return Effect.promise(
          () =>
            new Promise<void>(resolve => {
              hooks.releaseRead = resolve
              hooks.onReadStarted?.()
            }),
        ).pipe(Effect.andThen(fs.readFileString(path, encoding)))
      },
    }
    const stream = parser
      .parseStream()
      .pipe(Stream.provideService(FileSystem.FileSystem, hookedFs), Stream.provide(rootConfig()))
    yield* Stream.toAsyncIterable(stream)
  })()
}

describe('Antigravity captured scan pricing', () => {
  it('keeps a statusline parser on its creation snapshot across file IO and refreshes the next parser', async () => {
    const path = writeStatusLine()
    const provider = createAntigravityProvider()
    const sourceValue = source(path)
    const firstPricing = captureScanPricing()
    const parser = provider.createSessionParser(sourceValue, new Set())

    hooks.pauseNextRead = true
    let started!: () => void
    const readStarted = new Promise<void>(resolve => {
      started = resolve
    })
    hooks.onReadStarted = started
    const pendingFirst = collect(providerParserIterator(parser, rootConfig()))
    try {
      await readStarted
      setPriceOverrides({ [MODEL]: { input: 1000, output: 2000, cacheCreation: 3000, cacheRead: 4000 } })
    } finally {
      hooks.releaseRead?.()
    }

    const firstCalls = await pendingFirst
    expect(firstCalls).toHaveLength(1)
    expect(firstCalls[0]?.costUSD).toBe(firstPricing.calculateCost(MODEL, 10, 5, 3, 2, 0))

    const nextPricing = captureScanPricing()
    const nextCalls = await collect(
      providerParserIterator(provider.createSessionParser(sourceValue, new Set()), rootConfig()),
    )
    expect(nextCalls).toHaveLength(1)
    expect(nextCalls[0]?.costUSD).toBe(nextPricing.calculateCost(MODEL, 10, 5, 3, 2, 0))
    expect(nextCalls[0]?.costUSD).not.toBe(firstCalls[0]?.costUSD)
  })

  it('uses the captured snapshot for SQLite generator metadata after cache IO', async () => {
    const path = createSqliteGenMetadata()
    const firstPricing = captureScanPricing()
    const parser = createAntigravityProvider().createSessionParser(source(path), new Set())

    hooks.pauseSuffix = 'antigravity-results.json'
    hooks.pauseNextRead = true
    let started!: () => void
    const readStarted = new Promise<void>(resolve => {
      started = resolve
    })
    hooks.onReadStarted = started
    const pending = collect(parserIteratorWithPausedCacheRead(parser))
    try {
      await readStarted
      setPriceOverrides({ [MODEL]: { input: 1000, output: 2000, cacheCreation: 3000, cacheRead: 4000 } })
    } finally {
      hooks.releaseRead?.()
    }

    const calls = await pending
    expect(calls).toHaveLength(1)
    expect(calls[0]?.costUSD).toBe(firstPricing.calculateCost(MODEL, 10, 5, 0, 0, 0))
    // This fixture lacks the optional trajectory_metadata_blob table. Both
    // projections still share one read-only snapshot before falling back.
    expect(hooks.openedDatabase).toHaveBeenCalledTimes(1)
    expect(hooks.closedDatabase.mock.calls).toEqual(hooks.openedDatabase.mock.calls)
  })

  it('uses the captured snapshot for generator metadata returned by the local RPC', async () => {
    const cascadeId = 'rpc-captured-pricing'
    const conversationDir = join(root, '.gemini', 'antigravity-cli', 'conversations')
    const path = join(conversationDir, `${cascadeId}.pb`)
    await (await import('node:fs/promises')).mkdir(conversationDir, { recursive: true })
    writeFileSync(path, new Uint8Array())

    const firstPricing = captureScanPricing()
    hooks.pauseNextRpc = true
    let started!: () => void
    const rpcStarted = new Promise<void>(resolve => {
      started = resolve
    })
    hooks.onReadStarted = started
    const pending = providerParserIterator(
      createAntigravityProvider().createSessionParser(source(path), new Set()),
      rootConfig(),
    ).next()
    try {
      await rpcStarted
      setPriceOverrides({ [MODEL]: { input: 1000, output: 2000, cacheCreation: 3000, cacheRead: 4000 } })
    } finally {
      hooks.releaseRead?.()
    }

    const result = await pending
    expect(result.done).toBe(false)
    if (result.done) throw new Error('Antigravity RPC parser returned no call')
    expect(result.value.costUSD).toBe(firstPricing.calculateCost(MODEL, 10, 5, 0, 0, 0))

    const nextCascadeId = 'rpc-next-captured-pricing'
    const nextPath = join(conversationDir, `${nextCascadeId}.pb`)
    writeFileSync(nextPath, new Uint8Array())
    const nextPricing = captureScanPricing()
    const nextResult = await providerParserIterator(
      createAntigravityProvider().createSessionParser(source(nextPath), new Set()),
      rootConfig(),
    ).next()
    expect(nextResult.done).toBe(false)
    if (nextResult.done) throw new Error('Antigravity next RPC parser returned no call')
    expect(nextResult.value.costUSD).toBe(nextPricing.calculateCost(MODEL, 10, 5, 0, 0, 0))
    expect(nextResult.value.costUSD).not.toBe(result.value.costUSD)
  })

  it('uses the scan pricing capability supplied in provider context', async () => {
    const path = writeStatusLine()
    const pricing = captureScanPricing()
    setPriceOverrides({ [MODEL]: { input: 1000, output: 2000, cacheCreation: 3000, cacheRead: 4000 } })
    const calls = await collect(
      providerParserIterator(
        createAntigravityProvider().createSessionParser(source(path), new Set(), undefined, { pricing }),
        rootConfig(),
      ),
    )
    expect(calls).toHaveLength(1)
    expect(calls[0]?.costUSD).toBe(pricing.calculateCost(MODEL, 10, 5, 3, 2, 0))
  })
})
